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
  LOW_CONF_THRESHOLD,
  normalizeExtraction,
  parseUpiDate,
  shortId,
  validate,
  decideReview,
  normalizeBill,
  billOverallConfidence,
  validateBill,
  type NormalizedBill,
  type Extractor,
  type ExtractorResult,
  type Normalized,
  normalizeMerchant,
} from '@ledgerlens/core';
import type { MessageKey } from '@ledgerlens/core/evolution';
import { and, auditLog, bankStatements, captures, clientDocuments, clientGroups, clients, deCompanies, deGroups, deLedgers, entryProofs, eq, firms, gte, inArray, isNotNull, ne, notInArray, sql, transactions, waConnections, withFirm, type Tx, type ValueSources } from '@ledgerlens/db';
import { randomUUID } from 'node:crypto';
import { asInvoiceDuplicate, attachProof, decideMerge, entryOfQuoted, lockClient, pairCashLeg, pickAccount, promoteProof, scheduleRetally } from '@ledgerlens/server';
import { bumpUsage, enqueue, evolution, firmKeys, getObject, keys as storageKeys, logger, publish, putObject, RETRY } from '@ledgerlens/server';
import { isOfficeSupply } from '@ledgerlens/core/expense-heads';
import { fileWhatsAppDocument, isDocumentFile, sendToDocuments } from './whatsapp-documents';
import { registerEntryOf } from './register-entry';
import { readOnce } from './read-once';
import { captionRaw, captionText, readCaption } from './caption';
import { parseTextCapture } from './parse-text';
import { captionChecks, saysMoreThanName, type CaptionOutcome } from '@ledgerlens/core/caption';

const DUP_WINDOW_MS = 90 * 86_400_000;
const PHASH_MAX_DISTANCE = 4;

export interface ExtractDeps {
  primary?: Extractor;
  fallback?: Extractor;
  loadImage?: (key: string) => Promise<Buffer>;
  /** A person said "This is a bill" in Review: treat the file as a bill whatever the AI classifies. */
  forceType?: 'bill';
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

type Attempt = { kind: 'payment'; result: ExtractorResult; n: Normalized; flags: string[]; critical: string[]; warnings: string[]; similar: string | null };
type BillAttempt = { kind: 'bill'; result: ExtractorResult; b: NormalizedBill; overall: number; flags: string[]; critical: string[]; warnings: string[] };
type AnyAttempt = Attempt | BillAttempt;

const isSonnet = (model: string) => /sonnet|opus/i.test(model);

/** An order sent on WhatsApp (photo or PDF): filed in the client's Documents (sorted there as an order), no entry. */
async function fileOrder(firmId: string, c: typeof captures.$inferSelect): Promise<ExtractOutcome> {
  await sendToDocuments(firmId, c);
  await withFirm(firmId, (tx) => tx.update(captures).set({ status: 'not_payment', error: null }).where(eq(captures.id, c.id)));
  await publish(firmId, { type: 'capture', captureId: c.id, status: 'not_payment' });
  return { status: 'not_payment' };
}

export type ExtractOutcome =
  | { status: 'skipped'; reason: string }
  | { status: 'awaiting_key' }
  | { status: 'not_payment' }
  | { status: 'statement'; statementId: string }
  | { status: 'merged'; transactionId: string; action: 'attach' | 'promote' }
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
  if (!c.imageKey && !c.originalKey) return { status: 'skipped', reason: c.status };
  const isPdf = c.mime === 'application/pdf';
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
  // Caption first: its stored reading (read at intake; read here only for a capture that skipped intake) goes into the
  // AI read of the file as context and decides the purpose once the file's figures are known.
  const intent = await readCaption(firmId, c);
  const caption = captionText(c);

  // ---------------------------------------------------------------- 1. exact duplicate image (free)
  const exactDup = await withFirm(firmId, (tx) => findSameImage(tx, firmId, c, captureId));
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
  const image = await loadImage(isPdf || primary instanceof MockExtractor ? (c.originalKey ?? c.imageKey!) : c.imageKey!);
  const fileMime = isPdf ? 'application/pdf' : 'image/jpeg';
  const client = c.clientId ? await withFirm(firmId, async (tx) => (await tx.select({ n: clients.name, gstin: clients.gstin }).from(clients).where(eq(clients.id, c.clientId!)))[0] ?? null) : null;
  const clientName = client?.n ?? null;
  const vctx = { messageTs: c.messageTs, maxAmountPaise: settings.max_amount_paise };

  // pHash near-duplicate candidates (§9.1). UPI receipts from one app share a template, so perceptual similarity
  // alone cannot tell two payments apart. A candidate only counts when this capture has no readable UTR (a UTR
  // makes it identifiable — DUP_UTR covers equal UTRs), the amount is equal and the receipt time matches to the
  // minute. See backend/docs/adr/0003-near-duplicate-images.md.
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

  let chequeDate: Date | null = null;
  const attempt = async (ex: Extractor): Promise<AnyAttempt | 'not_payment' | 'statement' | 'order'> => {
    // Read once per file and model: a retry, a restart or the same file sent again reuses the saved read.
    const result = await readOnce({ firmId, clientId: c.clientId ?? '', sha256: c.clientId ? c.imageSha256 : null, kind: `capture:${ex.name}` }, () => ex.extract({ file: image, mime: fileMime, context: { caption } }));
    await withFirm(firmId, (tx) =>
      bumpUsage(tx, firmId, { haiku: isSonnet(result.model) ? 0 : 1, sonnet: isSonnet(result.model) ? 1 : 0, costMicroUsd: result.costMicroUsd }),
    );
    // §5.5: the same call classified the file first; code decides what happens next.
    const forcedBill = deps.forceType === 'bill';
    if (result.raw.document_type === 'bank_statement' && !forcedBill) return 'statement';
    // A purchase / sales order is never a bill: it is filed in Documents as a supporting document, with no entry.
    if (result.raw.document_type === 'order' && !forcedBill) return 'order';
    if (result.raw.document_type === 'bill' || forcedBill) {
      if (!result.raw.bill && !forcedBill) return 'not_payment';
      const billIn = result.raw.bill ?? { merchant_name: null, merchant_gstin: null, buyer_name: null, buyer_gstin: null, taxable_value: null, cgst: null, sgst: null, igst: null, bill_no: null, bill_date: null, total_amount: result.raw.amount ?? null, totals_seen: [], pay_mode_printed: null, card_last4: null, upi_ref: null, handwritten: false };
      const b = normalizeBill(billIn, { messageTs: c.messageTs, tz: settings.timezone, clientName, clientGstin: client?.gstin ?? null });
      const fc = (result.raw.field_confidence ?? {}) as Record<string, number>;
      const overall = billOverallConfidence(b, fc);
      const v = validateBill(b, fc, overall, { maxAmountPaise: settings.max_amount_paise });
      return { kind: 'bill', result, b, overall, flags: v.flags, critical: v.critical, warnings: v.warnings };
    }
    if (!result.raw.is_payment_screenshot) {
      // A cheque: its own date is the entry's date (one dated ahead has not been paid yet, so that date is not used).
      const on = result.raw.amount && result.raw.txn_datetime && (result.raw.field_confidence?.txn_datetime ?? 0) >= LOW_CONF_THRESHOLD ? parseUpiDate(result.raw.txn_datetime, settings.timezone, c.messageTs) : null;
      if (on && on.getTime() <= c.messageTs.getTime()) chequeDate = on;
      return 'not_payment';
    }
    const n = normalizeExtraction(result.raw, { messageTs: c.messageTs, tz: settings.timezone });
    const v = validate(n, { ...vctx, issues: result.raw.issues ?? [] });
    const similar = similarTo(n);
    const critical = similar ? [...v.critical, FLAGS.DUP_IMAGE_SIMILAR] : v.critical;
    const flags = similar ? [...v.flags, FLAGS.DUP_IMAGE_SIMILAR] : v.flags;
    return { kind: 'payment', result, n, flags, critical, warnings: v.warnings, similar };
  };
  const conf = (a: AnyAttempt) => (a.kind === 'bill' ? a.overall : a.n.overallConfidence);
  const passes = (a: AnyAttempt) => decideReview({ critical: a.critical, overallConfidence: conf(a), threshold: settings.auto_approve_threshold }) === 'auto_approved';

  let first: AnyAttempt | 'not_payment' | 'statement' | 'order';
  try {
    first = await attempt(primary);
  } catch (e) {
    if (e instanceof ExtractorPermanentError) return fail(firmId, captureId, e.message);
    await withFirm(firmId, (tx) => tx.update(captures).set({ status: 'queued', error: String(e) }).where(eq(captures.id, captureId)));
    throw e; // transient → BullMQ retry with backoff
  }
  // A lender's loan statement is loan papers (its EMI split is used), never one of the client's bank accounts.
  const loanPaper = first === 'statement' && isDocumentFile(c) && /(^|[^a-z])(loan|emi)([^a-z]|$)/i.test(`${c.caption ?? ''} ${c.documentName ?? ''}`) && !/bank[\s_-]*(statement|stmt)/i.test(`${c.caption ?? ''} ${c.documentName ?? ''}`);
  if (loanPaper) first = 'not_payment';
  if (first === 'statement') return routeToStatementInbox(firmId, c);
  if (first === 'order') return fileOrder(firmId, c);
  if (first === 'not_payment') {
    // Not a payment, bill or statement, but a document (PDF / spreadsheet): sorted in Documents like an upload.
    if (isDocumentFile(c)) await sendToDocuments(firmId, c);
    else if (c.caption?.trim()) {
      // A photo that is no proof itself ("paid 800 cash for auto" under a photo): the caption is what was sent.
      const r = await parseTextCapture(firmId, captureId, { fromCaption: true, printedDate: chequeDate });
      if (r.status === 'entry') return { status: 'extracted', transactionId: r.transactionId, reviewState: r.reviewState, modelUsed: 'rules (caption)', flags: r.flags };
    }
    await withFirm(firmId, (tx) => tx.update(captures).set({ status: 'not_payment', error: null }).where(eq(captures.id, captureId)));
    await publish(firmId, { type: 'capture', captureId, status: 'not_payment' });
    return { status: 'not_payment' };
  }

  let best: AnyAttempt = first;
  let reviewState: 'auto_approved' | 'needs_review' = passes(first) ? 'auto_approved' : 'needs_review';
  const attempts: AnyAttempt[] = [first];
  if (reviewState === 'needs_review') {
    try {
      const second = await attempt(fallback);
      // The stronger read says it is an order, not a bill: no entry is made from it.
      if (second === 'order') return fileOrder(firmId, c);
      if (second !== 'not_payment' && second !== 'statement' && second.kind === first.kind) {
        attempts.push(second);
        if (passes(second)) {
          best = second;
          reviewState = 'auto_approved';
        } else if (second.critical.length < first.critical.length || (second.critical.length === first.critical.length && conf(second) > conf(first))) {
          best = second;
        }
      }
    } catch (e) {
      logger.warn({ firmId, captureId, err: String(e) }, 'fallback model failed; keeping primary attempt for review');
    }
  }

  if (best.kind === 'bill') {
    const said = intent ? captionChecks(intent, { amountPaise: best.b.amountPaise, direction: best.b.direction, parties: [best.b.partyName], billKind: best.b.billKind, clientNames: [clientName] }) : null;
    // A tax invoice to the client for office supplies: an expense, its GST still input credit.
    const office = best.b.billKind === 'purchase' && isOfficeSupply(c.caption, clientName);
    if (office) best.b.billKind = 'expense';
    return saveBill(firmId, c, best, reviewState, attempts, settings.timezone, said, office);
  }
  const pay: Attempt = best;
  const evParties = (n: Normalized) =>
    n.direction === 'outflow' ? [n.payeeName, n.payeeVpa] : n.direction === 'inflow' ? [n.payerName, n.payerVpa] : [n.payeeName, n.payeeVpa, n.payerName, n.payerVpa];
  const said = intent ? captionChecks(intent, { amountPaise: pay.n.amountPaise, direction: pay.n.direction === 'unknown' ? null : pay.n.direction, parties: evParties(pay.n), note: pay.n.remarks, clientNames: [clientName] }) : null;
  // In or out comes from the reader's "sent / received" view; the names must agree with it. The other side of the
  // payment being the client itself (paid out to the client, or received from the client) means the view is wrong.
  const isClient = (name: string | null | undefined) => {
    const a = normalizeMerchant(clientName), b = normalizeMerchant(name);
    return a.length >= 4 && b.length >= 4 && (a === b || a.includes(b) || b.includes(a));
  };
  const directionClash =
    (pay.n.direction === 'outflow' && isClient(pay.n.payeeName) && !isClient(pay.n.payerName)) ||
    (pay.n.direction === 'inflow' && isClient(pay.n.payerName) && !isClient(pay.n.payeeName));

  // ---------------------------------------------------------------- 3. UTR duplicate + insert
  const out = await withFirm(firmId, async (tx) => {
    // Every duplicate check below runs under the client's lock: the same payment arriving at the same moment
    // (a retry, the other channel, a second copy) waits here and then sees the first one's entry.
    await lockClient(tx, c.clientId);
    const best = pay;
    let duplicateOf: string | null = null;
    let flags = best.flags;
    let state: string = reviewState;
    // The same file entered meanwhile (it was read while this one was being read).
    const sameFile = await findSameImage(tx, firmId, c, captureId);
    if (sameFile) {
      duplicateOf = sameFile.txnId;
      state = 'duplicate';
      flags = [...flags, FLAGS.DUP_IMAGE];
    }
    // The caption and the screenshot disagree (amount, person, purpose, company): held for the client to clarify.
    if (said?.flags.length) {
      flags = [...flags, ...said.flags];
      state = 'needs_review';
    }
    // Between two accounts of the client's own, both named in the message: it is neither in nor out.
    const ownBoth = !!(intent?.acct?.contra?.fromId && intent.acct.contra.toId);
    if (directionClash && !ownBoth && !duplicateOf) {
      flags = [...flags, FLAGS.DIRECTION_GUESSED];
      state = 'needs_review';
    }
    if (best.n.utr && !duplicateOf) {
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
    // A bank transfer's own reference (NEFT / RTGS / IMPS) identifies the payment as a UTR does.
    if (!best.n.utr && best.n.upiTxnId && best.n.amountPaise != null && c.clientId && !duplicateOf) {
      const [d] = await tx
        .select({ id: transactions.id })
        .from(transactions)
        .where(and(eq(transactions.firmId, firmId), eq(transactions.clientId, c.clientId), eq(transactions.upiTxnId, best.n.upiTxnId), eq(transactions.amountPaise, best.n.amountPaise), notInArray(transactions.reviewState, ['duplicate', 'rejected'])))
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
    const captionParty = intent?.party && !said?.flags.includes(FLAGS.CAPTION_PARTY_MISMATCH) ? intent.party : null;
    const printedName = (n.direction === 'inflow' ? n.payerName : n.payeeName)?.trim() || null;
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
      valueSources: { amount: n.amountPaise != null ? 'printed' : undefined, date: n.txnAtFromMessage ? 'message_time' : 'printed' } as ValueSources,
      overallConfidence: n.overallConfidence,
      validationFlags: flags,
      modelUsed: best.result.model,
      extractionRaw: {
        attempts: (attempts as Attempt[]).map((a) => ({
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
        ...captionRaw(said),
      } as Record<string, unknown>,
      reviewState: state as 'auto_approved' | 'needs_review' | 'duplicate',
      duplicateOf,
      source: 'screenshot' as const,
      // Caption first: the person the caption names ("advance to plumber Shanmugam" → Shanmugam) is the entry's
      // party when the screenshot agrees with it (a disagreement is held above); the screenshot's own names stay as
      // evidence (payer / payee). No caption person: the screenshot's name. The caption's words are the narration.
      // A printed name that is a customer / supplier in Books already, or that the caption only adds a place or the work
      // to, is that person: the caption's longer wording never opens a second account for them.
      partyName: captionParty && !(printedName && (saysMoreThanName(captionParty, printedName) || (await isKnownParty(tx, firmId, c.clientId, printedName)))) ? captionParty : printedName,
      narration: intent?.text ? intent.text.slice(0, 140) : null,
      // A bank app's transfer with no UPI id on either side is a bank transfer (NEFT / IMPS / RTGS), not UPI.
      payMode: n.provider === 'other' ? ('unknown' as const) : n.provider === 'bank_app' && !n.payerVpa && !n.payeeVpa ? ('bank_transfer' as const) : ('upi' as const),
      accountId: (await pickAccount(tx, firmId, c.clientId, {
        direction: n.direction,
        payMode: 'upi',
        payerAccountMasked: n.payerAccountMasked,
        payeeAccountMasked: n.payeeAccountMasked,
        payerBank: n.payerBank,
        payeeBank: n.payeeBank,
      })) ?? intent?.accountId ?? null,
    };
    // The words need a person's account (an advance, a refund, a balance) and neither they nor the screenshot name one.
    if (intent?.acct?.needsParty && !values.partyName && state === 'auto_approved') {
      values.validationFlags = flags = [...flags, FLAGS.PARTY_MISSING];
      values.reviewState = state = 'needs_review';
    }
    // §5.5 one payment = one entry: a screenshot of a payment already known from a bill or a text becomes its primary proof.
    if (state !== 'duplicate' && !said?.flags.length && c.clientId && n.amountPaise != null) {
      // Sent as a reply to the message that reported this payment: that message's entry, when the amount is the same.
      const quoted = await entryOfQuoted(tx, firmId, c.clientGroupId, c.quotedMessageId);
      const { decision } = quoted && quoted.source === 'text' && !quoted.billKind && !quoted.transferId && quoted.clientId === c.clientId && quoted.amountPaise === n.amountPaise
        ? { decision: { action: 'promote' as const, entryId: quoted.id } }
        : await decideMerge(tx, firmId, { kind: 'screenshot', clientId: c.clientId, amountPaise: n.amountPaise, direction: n.direction, txnAt: n.txnAt, utr: n.utr, merchant: n.direction === 'inflow' ? n.payerName : n.direction === 'outflow' ? n.payeeName : null }, settings.timezone);
      if (decision.action === 'promote' || decision.action === 'attach') {
        const { firmId: _f, clientId: _c, clientGroupId: _g, captureId: _cap, reviewState: _r, duplicateOf: _d, ...set } = values;
        void _f; void _c; void _g; void _cap; void _r; void _d;
        await promoteProof(tx, { firmId, entryId: decision.entryId, captureId, kind: 'screenshot', set });
        await tx.update(captures).set({ status: 'extracted', error: null, resubmissionOf }).where(eq(captures.id, captureId));
        await bumpUsage(tx, firmId, { captures: 1 });
        await scheduleRetally(tx, firmId, c.clientId, n.txnAt, 'screenshot-merged');
        return { id: decision.entryId, state: 'merged', flags };
      }
      if (decision.action === 'ambiguous') {
        values.validationFlags = flags = [...flags, FLAGS.POSSIBLE_SAME_PAYMENT];
        values.reviewState = 'needs_review';
        state = 'needs_review';
        values.extractionRaw = { ...values.extractionRaw, candidates: decision.candidateIds };
      }
    }
    const id = await insertTransaction(tx, values);
    if (intent?.acct?.contra && state === 'auto_approved' && !(intent.acct.contra.from === 'bank' && intent.acct.contra.to === 'bank')) await pairCashLeg(tx, firmId, id);
    await tx.update(captures).set({ status: 'extracted', error: null, resubmissionOf }).where(eq(captures.id, captureId));
    await bumpUsage(tx, firmId, { captures: 1 });
    await scheduleRetally(tx, firmId, c.clientId, n.txnAt, 'screenshot');
    return { id, state, flags };
  });

  await publish(firmId, { type: 'capture', captureId, status: 'extracted', transactionId: out.id, reviewState: out.state });
  if (settings.react_on_capture && c.clientGroupId) await reactInGroup(firmId, c.clientGroupId, c.rawMessage, out.state === 'needs_review' ? '⚠️' : '✅');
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

/** Whether Books has a customer or supplier of exactly this name. */
async function isKnownParty(tx: Tx, firmId: string, clientId: string | null, name: string): Promise<boolean> {
  if (!clientId) return false;
  const [l] = await tx.select({ id: deLedgers.id }).from(deLedgers)
    .innerJoin(deCompanies, eq(deCompanies.id, deLedgers.tallyCompanyId)).innerJoin(deGroups, eq(deGroups.id, deLedgers.groupId))
    .where(and(eq(deLedgers.firmId, firmId), eq(deCompanies.clientId, clientId), sql`${deCompanies.deletedAt} is null`, sql`${deLedgers.deletedAt} is null`,
      sql`lower(${deGroups.name}) in ('sundry debtors', 'sundry creditors')`, sql`lower(trim(${deLedgers.name})) = ${name.toLowerCase()}`)).limit(1);
  return !!l;
}

/** The live entry already made from this exact file (WhatsApp within the window, or Client Documents), if any. */
async function findSameImage(tx: Tx, firmId: string, c: typeof captures.$inferSelect, captureId: string): Promise<{ txnId: string } | undefined> {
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
        // A rejected entry is not in the books: the same image sent again is read as new.
        notInArray(transactions.reviewState, ['duplicate', 'rejected']),
      ),
    )
    .limit(1);
  if (d) return d;
  // The same file uploaded through Client Documents first (other channel): its entry is the original.
  const [doc] = await tx
    .select({ txnId: transactions.id })
    .from(clientDocuments)
    .innerJoin(transactions, eq(transactions.documentId, clientDocuments.id))
    .where(and(eq(clientDocuments.firmId, firmId), eq(clientDocuments.sha256, c.imageSha256!), notInArray(transactions.reviewState, ['duplicate', 'rejected'])))
    .limit(1);
  return doc;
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
/**
 * Review → "Read again with AI" removed an unsure reading (`oldId`) that copies of the same image were marked
 * duplicates of; once the image is read again, point those copies at the fresh entry.
 */
export async function relinkDuplicates(firmId: string, oldId: string, newId: string) {
  if (oldId === newId) return;
  await withFirm(firmId, (tx) =>
    tx.update(transactions).set({ duplicateOf: newId }).where(and(eq(transactions.firmId, firmId), eq(transactions.duplicateOf, oldId))),
  );
}

export async function insertTransaction(tx: Tx, v: TxnInsert): Promise<string> {
  for (let i = 0; i < 4; i++) {
    const sp = `sp_${i}`;
    await tx.execute(sql.raw(`savepoint ${sp}`));
    try {
      const [row] = await tx.insert(transactions).values({ ...v, shortId: shortId(8) }).returning({ id: transactions.id });
      await tx.execute(sql.raw(`release savepoint ${sp}`));
      if (v.captureId) await tx.insert(entryProofs).values({ firmId: v.firmId, transactionId: row!.id, captureId: v.captureId, kind: v.source === 'bill' ? 'bill' : v.source === 'text' ? 'text' : 'screenshot', isPrimary: true }).onConflictDoNothing();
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
      if (msg.includes('txn_invoice_uq') && v.reviewState !== 'duplicate') {
        // The same invoice is already in the Ledger (e.g. sent in Client Documents): this copy is its duplicate.
        v = await asInvoiceDuplicate(tx, v);
        continue;
      }
      if (msg.includes('txn_firm_short_uq')) continue;
      throw e;
    }
  }
  throw new Error('could not insert transaction');
}

/** The AI said "bank statement": file the original in the statements inbox (§5.1) and let statement-intake read it. */
async function routeToStatementInbox(firmId: string, c: typeof captures.$inferSelect): Promise<ExtractOutcome> {
  if (!c.clientId) return fail(firmId, c.id, 'statement without a client');
  const key = c.originalKey ?? c.imageKey!;
  const buf = await getObject(key);
  const statementId = randomUUID();
  const isPdf = c.mime === 'application/pdf';
  const fileName = c.documentName ?? `whatsapp-${c.id.slice(0, 8)}.${isPdf ? 'pdf' : key.split('.').pop()}`;
  const fileKey = storageKeys.statement(firmId, statementId, fileName.replace(/[^\w.-]/g, '_'));
  await putObject(fileKey, buf, c.mime ?? 'application/octet-stream');
  await withFirm(firmId, async (tx) => {
    await tx.insert(bankStatements).values({ id: statementId, firmId, clientId: c.clientId!, bankName: 'Unknown bank', fileKey, fileName, fileKind: isPdf ? 'pdf_scanned' : 'image', source: 'whatsapp', captureId: c.id, parseStatus: 'queued' });
    await tx.update(captures).set({ status: 'statement', error: null }).where(eq(captures.id, c.id));
  });
  await enqueue('statement-intake', { firmId, statementId }, { jobId: `stmt-${statementId}`, ...RETRY });
  await publish(firmId, { type: 'capture', captureId: c.id, status: 'statement' });
  await fileWhatsAppDocument(firmId, c, { docType: 'bank_statement', statementId });
  return { status: 'statement', statementId };
}

/**
 * §5.5 bill flow: AI read the bill, code decides. A bill for a payment already in the books (same client, amount,
 * direction, ±1 day) is attached as an extra proof — never counted twice. A bill over a text-only entry becomes its
 * primary proof. Same merchant + bill no + amount as an existing entry → duplicate. Cash bills go to the Cash Book.
 */
async function saveBill(
  firmId: string,
  c: typeof captures.$inferSelect,
  best: BillAttempt,
  reviewState: 'auto_approved' | 'needs_review',
  attempts: AnyAttempt[],
  tz: string,
  said: CaptionOutcome | null = null,
  itc = false,
): Promise<ExtractOutcome> {
  const b = best.b;
  // The caption and the bill disagree: held for the client to clarify (never merged into another entry meanwhile).
  const held = !!said?.flags.length;
  if (held) reviewState = 'needs_review';
  const out = await withFirm(firmId, async (tx) => {
    const accountId = await pickAccount(tx, firmId, c.clientId, { direction: b.direction, payMode: b.payMode });
    const values = {
      firmId,
      clientId: c.clientId,
      clientGroupId: c.clientGroupId,
      captureId: c.id,
      source: 'bill' as const,
      amountPaise: b.amountPaise,
      txnAt: b.txnAt ?? c.messageTs,
      utr: b.utr,
      direction: b.direction,
      partyName: b.partyName,
      payeeName: b.direction === 'outflow' ? b.partyName : null,
      payerName: b.direction === 'inflow' ? b.partyName : null,
      billNo: b.billNo,
      billKind: b.billKind,
      billTax: b.billKind === 'expense' && !itc ? null : { ...(itc ? { itc: true } : {}), partyGstin: b.partyGstin, taxablePaise: b.taxablePaise, cgstPaise: b.cgstPaise, sgstPaise: b.sgstPaise, igstPaise: b.igstPaise },
      payMode: b.payMode,
      cardLast4: b.cardLast4,
      accountId,
      narration: [b.partyName, b.billNo ? `Bill ${b.billNo}` : null].filter(Boolean).join(' · ') || null,
      txnStatus: 'success' as const,
      provider: 'other' as const,
      overallConfidence: best.overall,
      fieldConfidence: (best.result.raw.field_confidence ?? {}) as Record<string, number>,
      valueSources: { amount: b.amountPaise != null ? 'printed' : undefined, date: b.dateFromMessage || !b.txnAt ? 'message_time' : 'printed' } as ValueSources,
      validationFlags: held ? [...best.flags, ...said!.flags] : best.flags,
      modelUsed: best.result.model,
      extractionRaw: {
        ...captionRaw(said),
        documentType: 'bill',
        attempts: attempts.map((a) => ({ model: a.result.model, raw: a.result.raw, flags: a.flags, costMicroUsd: a.result.costMicroUsd })),
        totalsSeenPaise: b.totalsSeenPaise,
        dateFromMessage: b.dateFromMessage,
      } as Record<string, unknown>,
      reviewState: reviewState as 'auto_approved' | 'needs_review' | 'duplicate',
      duplicateOf: null as string | null,
    };
    // The photo of a bill whose register row is already entered: the photo is that entry's proof, not a second bill.
    const listed = c.clientId ? await (async () => { await lockClient(tx, c.clientId); return registerEntryOf(tx, firmId, c.clientId!, { kind: b.billKind, billNo: b.billNo, amountPaise: b.amountPaise, partyName: b.partyName, partyGstin: b.partyGstin }); })() : null;
    if (listed) {
      await attachProof(tx, { firmId, entryId: listed.id, captureId: c.id, kind: 'bill', fill: { payMode: b.payMode, cardLast4: b.cardLast4, accountId } });
      await tx.update(captures).set({ status: 'extracted', error: null }).where(eq(captures.id, c.id));
      await scheduleRetally(tx, firmId, c.clientId, values.txnAt, 'bill-attached');
      return { id: listed.id, state: 'attached', merged: 'attach' as const };
    }
    if (!held && c.clientId && b.amountPaise != null) {
      const { decision } = await decideMerge(tx, firmId, { kind: 'bill', clientId: c.clientId, amountPaise: b.amountPaise, direction: b.direction, txnAt: values.txnAt, merchant: b.partyName, billNo: b.billNo, invoice: b.billKind !== 'expense', billKind: b.billKind }, tz);
      if (decision.action === 'attach') {
        await attachProof(tx, { firmId, entryId: decision.entryId, captureId: c.id, kind: 'bill', fill: { partyName: b.partyName, billNo: b.billNo, payMode: b.payMode, cardLast4: b.cardLast4, accountId } });
        await tx.update(captures).set({ status: 'extracted', error: null }).where(eq(captures.id, c.id));
        await scheduleRetally(tx, firmId, c.clientId, values.txnAt, 'bill-attached');
        return { id: decision.entryId, state: 'attached', merged: 'attach' as const };
      }
      if (decision.action === 'promote') {
        const { firmId: _f, clientId: _c, clientGroupId: _g, captureId: _cap, reviewState: _r, duplicateOf: _d, ...set } = values;
        void _f; void _c; void _g; void _cap; void _r; void _d;
        await promoteProof(tx, { firmId, entryId: decision.entryId, captureId: c.id, kind: 'bill', set });
        await tx.update(captures).set({ status: 'extracted', error: null }).where(eq(captures.id, c.id));
        await scheduleRetally(tx, firmId, c.clientId, values.txnAt, 'bill-promoted');
        return { id: decision.entryId, state: 'promoted', merged: 'promote' as const };
      }
      if (decision.action === 'duplicate') {
        values.reviewState = 'duplicate';
        values.duplicateOf = decision.entryId;
        values.validationFlags = [...values.validationFlags, FLAGS.DUP_IMAGE];
      }
      if (decision.action === 'ambiguous') {
        values.reviewState = 'needs_review';
        values.validationFlags = [...values.validationFlags, FLAGS.POSSIBLE_SAME_PAYMENT];
        values.extractionRaw.candidates = decision.candidateIds;
      }
    }
    const id = await insertTransaction(tx, values);
    await tx.update(captures).set({ status: 'extracted', error: null }).where(eq(captures.id, c.id));
    await bumpUsage(tx, firmId, { captures: 1 });
    await scheduleRetally(tx, firmId, c.clientId, values.txnAt, 'bill');
    return { id, state: values.reviewState, merged: null };
  });
  await publish(firmId, { type: 'capture', captureId: c.id, status: 'extracted', transactionId: out.id, reviewState: out.state });
  logger.info({ firmId, captureId: c.id, txn: out.id, state: out.state, model: best.result.model, flags: best.flags }, 'bill extracted');
  // A sales / purchase invoice is not an expense: it is also filed in the client's Documents (pointing at this entry).
  if (b.billKind !== 'expense' && !out.merged && out.state !== 'duplicate')
    await fileWhatsAppDocument(firmId, c, { docType: b.billKind === 'sale' ? 'sales_invoice' : 'purchase_bill', transactionId: out.id, party: b.partyName });
  if (out.merged) return { status: 'merged', transactionId: out.id, action: out.merged };
  return { status: 'extracted', transactionId: out.id, reviewState: out.state, modelUsed: best.result.model, flags: best.flags };
}
