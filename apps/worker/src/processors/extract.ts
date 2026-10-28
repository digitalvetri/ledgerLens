/**
 * extract job (§8.1). Order of operations:
 *   exact-duplicate image (no AI call) → firm's own AI key present? → primary model → not_payment?
 *   → validate → pass? auto_approved : fallback model → validate → pass? auto_approved : needs_review (best attempt)
 *   → UTR duplicate check (BEFORE insert, so the partial unique index never fires on the happy path) → insert.
 * Each firm brings its own Anthropic key (one-time licence, no platform billing). Without a key the capture is held
 * as `awaiting_key` and released automatically when an admin saves one (Settings → API keys).
 */
import {
  createExtractor,
  ExtractorPermanentError,
  FLAGS,
  hammingHex,
  MockExtractor,
  normalizeExtraction,
  shortId,
  validate,
  decideReview,
  type Extractor,
  type ExtractorResult,
  type Normalized,
} from '@ledgerlens/core';
import type { MessageKey } from '@ledgerlens/core/evolution';
import { and, auditLog, captures, clientGroups, eq, firms, gte, inArray, isNotNull, ne, notInArray, sql, transactions, waConnections, withFirm, type Tx } from '@ledgerlens/db';
import { bumpUsage, enqueue, evolution, firmKeys, getObject, logger, publish } from '@ledgerlens/server';

const DUP_WINDOW_MS = 90 * 86_400_000;
const PHASH_MAX_DISTANCE = 4;

export interface ExtractDeps {
  primary?: Extractor;
  fallback?: Extractor;
  loadImage?: (key: string) => Promise<Buffer>;
}

/** Extractors bound to the firm's own API key (cached per key; the key itself never leaves this process). */
const cache = new Map<string, { primary: Extractor; fallback: Extractor }>();
function extractorsFor(apiKey: string) {
  let e = cache.get(apiKey);
  if (!e) {
    const mode = (process.env.EXTRACTOR as 'anthropic' | 'mock') ?? 'mock';
    e = {
      primary: createExtractor({ EXTRACTOR: mode, ANTHROPIC_API_KEY: apiKey, model: process.env.ANTHROPIC_MODEL_PRIMARY ?? 'claude-haiku-5-5' }),
      fallback: createExtractor({ EXTRACTOR: mode, ANTHROPIC_API_KEY: apiKey, model: process.env.ANTHROPIC_MODEL_FALLBACK ?? 'claude-sonnet-5-5' }),
    };
    if (cache.size > 500) cache.clear();
    cache.set(apiKey, e);
  }
  return e;
}

type Attempt = { result: ExtractorResult; n: Normalized; flags: string[]; critical: string[]; warnings: string[]; similar: string | null };

const isSonnet = (model: string) => /sonnet|opus/i.test(model);

export type ExtractOutcome =
  | { status: 'skipped'; reason: string }
  | { status: 'awaiting_key' }
  | { status: 'not_payment' }
  | { status: 'failed'; error: string }
  | { status: 'extracted'; transactionId: string; reviewState: string; modelUsed: string; flags: string[] };

export async function processExtract(firmId: string, captureId: string, deps: ExtractDeps = {}): Promise<ExtractOutcome> {
  const loadImage = deps.loadImage ?? getObject;

  const ctx = await withFirm(firmId, async (tx) => {
    const [c] = await tx.select().from(captures).where(eq(captures.id, captureId));
    const [f] = await tx.select().from(firms).where(eq(firms.id, firmId));
    return c && f ? { c, firm: f } : null;
  });
  if (!ctx) return { status: 'skipped', reason: 'missing' };
  const { c, firm } = ctx;
  if (!c.imageKey) return { status: 'skipped', reason: c.status };
  // Atomic claim: exactly one extractor proceeds per capture (BullMQ retries, a released awaiting_key or a
  // manual run can overlap). A 'processing' row older than 5 minutes belongs to a crashed attempt and is reclaimable.
  const claimed = await withFirm(firmId, (tx) =>
    tx
      .update(captures)
      .set({ status: 'processing', attempts: c.attempts + 1 })
      .where(
        and(
          eq(captures.id, captureId),
          sql`(${captures.status} in ('queued', 'awaiting_key') or (${captures.status} = 'processing' and ${captures.updatedAt} < now() - interval '5 minutes'))`,
        ),
      )
      .returning({ id: captures.id }),
  );
  if (!claimed.length) return { status: 'skipped', reason: `not claimable (${c.status})` };
  const settings = firm.settings;

  // ---------------------------------------------------------------- 1. exact duplicate image (free)
  const exactDup = await withFirm(firmId, async (tx) => {
    const [d] = await tx
      .select({ txnId: transactions.id })
      .from(captures)
      .innerJoin(transactions, eq(transactions.captureId, captures.id))
      .where(
        and(
          eq(captures.firmId, firmId),
          eq(captures.imageSha256, c.imageSha256!),
          ne(captures.id, captureId),
          gte(captures.messageTs, new Date(c.messageTs.getTime() - DUP_WINDOW_MS)),
          ne(transactions.reviewState, 'duplicate'),
        ),
      )
      .limit(1);
    return d;
  });
  if (exactDup) {
    const txnId = await withFirm(firmId, async (tx) => {
      const [orig] = await tx.select().from(transactions).where(eq(transactions.id, exactDup.txnId));
      const id = await insertTransaction(tx, {
        firmId,
        clientId: c.clientId,
        clientGroupId: c.clientGroupId,
        captureId,
        amountPaise: orig!.amountPaise,
        txnAt: orig!.txnAt,
        utr: orig!.utr,
        upiTxnId: orig!.upiTxnId,
        provider: orig!.provider,
        txnStatus: orig!.txnStatus,
        payerName: orig!.payerName,
        payeeName: orig!.payeeName,
        payerVpa: orig!.payerVpa,
        payeeVpa: orig!.payeeVpa,
        remarks: orig!.remarks,
        direction: orig!.direction,
        fieldConfidence: orig!.fieldConfidence,
        overallConfidence: orig!.overallConfidence,
        validationFlags: [FLAGS.DUP_IMAGE],
        modelUsed: 'none (exact duplicate)',
        reviewState: 'duplicate',
        duplicateOf: exactDup.txnId,
      });
      await tx.update(captures).set({ status: 'extracted', error: null }).where(eq(captures.id, captureId));
      return id;
    });
    await publish(firmId, { type: 'capture', captureId, status: 'extracted', transactionId: txnId, reviewState: 'duplicate' });
    logger.info({ firmId, captureId, duplicateOf: exactDup.txnId }, 'exact duplicate image');
    return { status: 'extracted', transactionId: txnId, reviewState: 'duplicate', modelUsed: 'none', flags: [FLAGS.DUP_IMAGE] };
  }

  // ---------------------------------------------------------------- 2. the firm's own AI key
  const keys = await withFirm(firmId, (tx) => firmKeys(tx, firmId));
  if (firm.status === 'suspended' || !keys.anthropicKey) {
    await withFirm(firmId, (tx) => tx.update(captures).set({ status: 'awaiting_key' }).where(eq(captures.id, captureId)));
    await publish(firmId, { type: 'capture', captureId, status: 'awaiting_key' });
    await enqueue('usage-rollup', {}, { jobId: `key-missing-${firmId}-${Math.floor(Date.now() / 3_600_000)}`, delay: 5000 });
    logger.info({ firmId, captureId, firmStatus: firm.status }, 'awaiting_key: no AI API key for firm');
    return { status: 'awaiting_key' };
  }
  const { primary, fallback } = deps.primary && deps.fallback ? { primary: deps.primary, fallback: deps.fallback } : extractorsFor(keys.anthropicKey);

  // The model sees the normalized JPEG (§8.3). The mock extractor reads its payload from the original PNG's
  // text chunk, which JPEG re-encoding drops, so mock runs read the original.
  const image = await loadImage(primary instanceof MockExtractor ? (c.originalKey ?? c.imageKey) : c.imageKey);
  const vctx = { messageTs: c.messageTs, maxAmountPaise: settings.max_amount_paise };

  // pHash near-duplicate candidates (§9.1). UPI receipts from one app share a template, so perceptual similarity
  // alone cannot tell two payments apart. A candidate only counts when this capture has no readable UTR (a UTR
  // makes it identifiable — DUP_UTR covers equal UTRs), the amount is equal and the receipt time matches to the
  // minute. See docs/adr/0003-near-duplicate-images.md.
  const nearCandidates = c.imagePhash
    ? await withFirm(firmId, async (tx) => {
        const rows = await tx
          .select({ phash: captures.imagePhash, txnId: transactions.id, amountPaise: transactions.amountPaise, txnAt: transactions.txnAt })
          .from(captures)
          .innerJoin(transactions, eq(transactions.captureId, captures.id))
          .where(and(eq(captures.firmId, firmId), ne(captures.id, captureId), isNotNull(captures.imagePhash), gte(captures.messageTs, new Date(c.messageTs.getTime() - DUP_WINDOW_MS))))
          .limit(5000);
        return rows.filter((r) => hammingHex(r.phash!, c.imagePhash!) <= PHASH_MAX_DISTANCE);
      })
    : [];
  const similarTo = (n: Normalized) =>
    n.utr
      ? null
      : (nearCandidates.find(
          (r) =>
            r.amountPaise != null &&
            r.amountPaise === n.amountPaise &&
            (n.txnAtFromMessage || !r.txnAt || Math.abs(r.txnAt.getTime() - n.txnAt.getTime()) < 60_000),
        )?.txnId ?? null);

  const attempt = async (ex: Extractor): Promise<Attempt | 'not_payment'> => {
    const result = await ex.extract({ image, mime: 'image/jpeg' });
    await withFirm(firmId, (tx) =>
      bumpUsage(tx, firmId, { haiku: isSonnet(result.model) ? 0 : 1, sonnet: isSonnet(result.model) ? 1 : 0, costMicroUsd: result.costMicroUsd }),
    );
    if (!result.raw.is_payment_screenshot) return 'not_payment';
    const n = normalizeExtraction(result.raw, { messageTs: c.messageTs, tz: settings.timezone });
    const v = validate(n, { ...vctx, issues: result.raw.issues ?? [] });
    const similar = similarTo(n);
    const critical = similar ? [...v.critical, FLAGS.DUP_IMAGE_SIMILAR] : v.critical;
    const flags = similar ? [...v.flags, FLAGS.DUP_IMAGE_SIMILAR] : v.flags;
    return { result, n, flags, critical, warnings: v.warnings, similar };
  };
  const passes = (a: Attempt) => decideReview({ critical: a.critical, overallConfidence: a.n.overallConfidence, threshold: settings.auto_approve_threshold }) === 'auto_approved';

  let first: Attempt | 'not_payment';
  try {
    first = await attempt(primary);
  } catch (e) {
    if (e instanceof ExtractorPermanentError) return fail(firmId, captureId, e.message);
    await withFirm(firmId, (tx) => tx.update(captures).set({ status: 'queued', error: String(e) }).where(eq(captures.id, captureId)));
    throw e; // transient → BullMQ retry with backoff
  }
  if (first === 'not_payment') {
    await withFirm(firmId, (tx) => tx.update(captures).set({ status: 'not_payment', error: null }).where(eq(captures.id, captureId)));
    await publish(firmId, { type: 'capture', captureId, status: 'not_payment' });
    return { status: 'not_payment' };
  }

  let best = first;
  let reviewState: 'auto_approved' | 'needs_review' = passes(first) ? 'auto_approved' : 'needs_review';
  const attempts: Attempt[] = [first];
  if (reviewState === 'needs_review') {
    try {
      const second = await attempt(fallback);
      if (second !== 'not_payment') {
        attempts.push(second);
        if (passes(second)) {
          best = second;
          reviewState = 'auto_approved';
        } else if (second.critical.length < first.critical.length || (second.critical.length === first.critical.length && second.n.overallConfidence > first.n.overallConfidence)) {
          best = second;
        }
      }
    } catch (e) {
      logger.warn({ firmId, captureId, err: String(e) }, 'fallback model failed; keeping primary attempt for review');
    }
  }

  // ---------------------------------------------------------------- 3. UTR duplicate + insert
  const out = await withFirm(firmId, async (tx) => {
    let duplicateOf: string | null = null;
    let flags = best.flags;
    let state: string = reviewState;
    if (best.n.utr) {
      const [d] = await tx
        .select({ id: transactions.id })
        .from(transactions)
        .where(and(eq(transactions.firmId, firmId), eq(transactions.utr, best.n.utr), notInArray(transactions.reviewState, ['duplicate', 'rejected'])))
        .limit(1);
      if (d) {
        duplicateOf = d.id;
        state = 'duplicate';
        flags = [...flags, FLAGS.DUP_UTR];
      }
    }
    if (best.similar && !duplicateOf) duplicateOf = best.similar;
    const resubmissionOf = c.quotedMessageId ? await findResubmission(tx, firmId, c.quotedMessageId) : null;
    const n = best.n;
    const values = {
      firmId,
      clientId: c.clientId,
      clientGroupId: c.clientGroupId,
      captureId,
      amountPaise: n.amountPaise,
      txnAt: n.txnAt,
      utr: n.utr,
      upiTxnId: n.upiTxnId,
      provider: n.provider,
      txnStatus: n.txnStatus,
      payerName: n.payerName,
      payerVpa: n.payerVpa,
      payerAccountMasked: n.payerAccountMasked,
      payerBank: n.payerBank,
      payeeName: n.payeeName,
      payeeVpa: n.payeeVpa,
      payeeAccountMasked: n.payeeAccountMasked,
      payeeBank: n.payeeBank,
      remarks: n.remarks,
      direction: n.direction,
      fieldConfidence: n.fieldConfidence,
      overallConfidence: n.overallConfidence,
      validationFlags: flags,
      modelUsed: best.result.model,
      extractionRaw: {
        attempts: attempts.map((a) => ({
          model: a.result.model,
          raw: a.result.raw,
          flags: a.flags,
          inputTokens: a.result.inputTokens,
          outputTokens: a.result.outputTokens,
          cacheReadTokens: a.result.cacheReadTokens,
          latencyMs: a.result.latencyMs,
          costMicroUsd: a.result.costMicroUsd,
        })),
        txnAtFromMessage: n.txnAtFromMessage,
        utrRaw: n.utrRaw,
      },
      reviewState: state as 'auto_approved' | 'needs_review' | 'duplicate',
      duplicateOf,
    };
    const id = await insertTransaction(tx, values);
    await tx.update(captures).set({ status: 'extracted', error: null, resubmissionOf }).where(eq(captures.id, captureId));
    await bumpUsage(tx, firmId, { captures: 1 });
    return { id, state, flags };
  });

  await publish(firmId, { type: 'capture', captureId, status: 'extracted', transactionId: out.id, reviewState: out.state });
  if (settings.react_on_capture) await reactInGroup(firmId, c.clientGroupId, c.rawMessage, out.state === 'needs_review' ? '⚠️' : '✅');
  logger.info({ firmId, captureId, txn: out.id, reviewState: out.state, model: best.result.model, flags: out.flags }, 'extracted');
  return { status: 'extracted', transactionId: out.id, reviewState: out.state, modelUsed: best.result.model, flags: out.flags };
}

/** Optional group feedback (§7, off by default because bot activity raises ban risk). Never fails the job. */
async function reactInGroup(firmId: string, groupId: string, raw: unknown, emoji: string) {
  try {
    const key = (raw as { key?: MessageKey } | null)?.key;
    if (!key) return;
    const instance = await withFirm(firmId, async (tx) => {
      const [r] = await tx
        .select({ i: waConnections.evolutionInstance })
        .from(clientGroups)
        .innerJoin(waConnections, eq(waConnections.id, clientGroups.waConnectionId))
        .where(eq(clientGroups.id, groupId));
      return r?.i;
    });
    if (instance) await evolution().sendReaction(instance, key, emoji);
  } catch (e) {
    logger.warn({ firmId, err: String(e) }, 'group reaction failed');
  }
}

async function fail(firmId: string, captureId: string, error: string): Promise<ExtractOutcome> {
  await withFirm(firmId, (tx) => tx.update(captures).set({ status: 'failed', error }).where(eq(captures.id, captureId)));
  await publish(firmId, { type: 'capture', captureId, status: 'failed' });
  return { status: 'failed', error };
}

/** "Ask in group" replies store the sent message id; a reply to it links the new capture as a resubmission (§11.4). */
async function findResubmission(tx: Tx, firmId: string, quotedId: string): Promise<string | null> {
  const [r] = await tx
    .select({ entityId: auditLog.entityId })
    .from(auditLog)
    .where(and(eq(auditLog.firmId, firmId), eq(auditLog.action, 'wa.ask_in_group'), sql`${auditLog.meta}->>'sentMessageId' = ${quotedId}`))
    .limit(1);
  if (!r?.entityId) return null;
  const [t] = await tx.select({ captureId: transactions.captureId }).from(transactions).where(eq(transactions.id, r.entityId));
  return t?.captureId ?? null;
}

type TxnInsert = Omit<typeof transactions.$inferInsert, 'shortId'>;

/** Inserts with a fresh 8-char base62 short id; retries on the (rare) per-firm collision and on a UTR race. */
export async function insertTransaction(tx: Tx, v: TxnInsert): Promise<string> {
  for (let i = 0; i < 4; i++) {
    const sp = `sp_${i}`;
    await tx.execute(sql.raw(`savepoint ${sp}`));
    try {
      const [row] = await tx.insert(transactions).values({ ...v, shortId: shortId(8) }).returning({ id: transactions.id });
      await tx.execute(sql.raw(`release savepoint ${sp}`));
      return row!.id;
    } catch (e) {
      await tx.execute(sql.raw(`rollback to savepoint ${sp}`));
      const msg = String((e as { cause?: unknown }).cause ?? e);
      if (msg.includes('txn_firm_utr_uq') && v.utr) {
        // Concurrent extraction of the same UTR — this one becomes the duplicate.
        const [d] = await tx.select({ id: transactions.id }).from(transactions).where(and(eq(transactions.firmId, v.firmId), eq(transactions.utr, v.utr), inArray(transactions.reviewState, ['auto_approved', 'needs_review', 'approved'])));
        v = { ...v, reviewState: 'duplicate', duplicateOf: d?.id ?? null, validationFlags: [...(v.validationFlags ?? []), FLAGS.DUP_UTR] };
        continue;
      }
      if (msg.includes('txn_firm_short_uq')) continue;
      throw e;
    }
  }
  throw new Error('could not insert transaction');
}
