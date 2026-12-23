/**
 * Free regression check of AI reading: the AI's saved answers (transactions.extraction_raw.attempts[].raw) are run
 * again through TODAY's rules (judge-read.ts: normalise, validate, auto-approve gate) and compared with what people
 * finally kept. No AI is called and nothing is re-read. It answers:
 * - per read field: does today's reading of the saved answer agree with the final entry?
 * - which entries would today's rules auto-approve although a person corrected a read field (the dangerous case);
 * - which entries today's rules decide differently from when they came in (rules changed since).
 * Context checks that need the moment of arrival (caption, near-duplicate photo, merge) are not re-run: their flags
 * on the entry are carried over as they are.
 */
import { extractionSchema, FLAG_META, FLAGS, type ExtractionRaw, type FlagCode } from '@ledgerlens/core';
import { and, captures, clients, eq, firms, gte, inArray, isNotNull, notInArray, transactionEdits, transactions, withFirm } from '@ledgerlens/db';
import { isAiModel, READ_FIELDS, WINDOW_DAYS } from './ai-accuracy';
import { judgeBill, judgedConfidence, judgedPasses, judgePayment, type JudgeCtx, type JudgedBill, type JudgedPayment } from './judge-read';

/** Flags the read rules themselves raise (everything else on an entry comes from context and is carried over). */
export const RULE_FLAGS: ReadonlySet<string> = new Set<string>([
  FLAGS.AMOUNT_MISSING, FLAGS.AMOUNT_RANGE, FLAGS.UTR_FORMAT, FLAGS.UTR_MISSING, FLAGS.DATE_FUTURE, FLAGS.DATE_STALE, FLAGS.DATE_MISSING,
  FLAGS.DATE_FROM_MESSAGE, FLAGS.STATUS_NOT_SUCCESS, FLAGS.LOW_CONF_FIELD, FLAGS.VPA_FORMAT, FLAGS.MULTI_TXN, FLAGS.EDIT_SUSPECTED,
  FLAGS.BILL_TOTAL_MISSING, FLAGS.MULTI_TOTAL, FLAGS.HANDWRITTEN, FLAGS.CASH_OVER_LIMIT,
]);

/** Read fields compared, per kind (party for a payment is a bookkeeping choice, the caption can set it). */
export const COMPARED: Record<'bill' | 'screenshot', readonly string[]> = {
  screenshot: ['amountPaise', 'txnAt', 'utr', 'upiTxnId', 'provider', 'txnStatus', 'payerName', 'payerVpa', 'payeeName', 'payeeVpa', 'direction'],
  bill: ['amountPaise', 'txnAt', 'utr', 'direction', 'billNo'],
};
export const FIELD_LABEL: Record<string, string> = { ...READ_FIELDS, billNo: 'Bill no' };

type Val = string | number | Date | null | undefined;
export interface ReplayRow {
  id: string;
  kind: 'bill' | 'screenshot';
  attempts: unknown[]; // saved AI answers, in the order they were read
  ctx: JudgeCtx;
  threshold: number;
  /** State when it came in (before any person approved / rejected it). */
  firstState: string;
  flags: string[]; // flags on the entry now
  final: Record<string, Val>; // the entry as people kept it
  corrected: string[]; // read fields a person changed
}

export type FieldOutcome = 'agree' | 'misread' | 'fixed_by_rules' | 'changed_since';
export interface ReplayResult {
  id: string;
  kind: 'bill' | 'screenshot';
  state: 'auto_approved' | 'needs_review' | 'unreadable';
  confidence: number | null;
  flags: string[];
  fields: Record<string, FieldOutcome>;
  /** Today's rules would auto-approve it, yet a person corrected a read field. */
  danger: boolean;
  /** Decided differently from when it came in. */
  drift: boolean;
}

const norm = (v: Val): string | null => {
  if (v == null || v === '') return null;
  if (v instanceof Date) return String(Math.floor(v.getTime() / 60_000)); // to the minute
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v)) return String(Math.floor(Date.parse(v) / 60_000));
  return String(v).trim().toLowerCase();
};

function parseRaw(raw: unknown): ExtractionRaw | null {
  const p = extractionSchema.safeParse(raw);
  return p.success ? p.data : null;
}

function readValues(j: JudgedBill | JudgedPayment): Record<string, Val> {
  if (j.kind === 'bill') return { amountPaise: j.b.amountPaise, txnAt: j.b.txnAt, utr: j.b.utr, direction: j.b.direction, billNo: j.b.billNo };
  const n = j.n;
  return { amountPaise: n.amountPaise, txnAt: n.txnAt, utr: n.utr, upiTxnId: n.upiTxnId, provider: n.provider, txnStatus: n.txnStatus, payerName: n.payerName, payerVpa: n.payerVpa, payeeName: n.payeeName, payeeVpa: n.payeeVpa, direction: n.direction };
}

/** Pure: today's decision for one entry's saved AI answers, compared with what people kept. */
export function replayEntry(r: ReplayRow): ReplayResult {
  const judged: (JudgedBill | JudgedPayment)[] = [];
  for (const a of r.attempts) {
    const raw = parseRaw((a as { raw?: unknown } | null)?.raw);
    if (!raw) continue;
    try {
      judged.push(r.kind === 'bill' ? judgeBill(raw, r.ctx) : judgePayment(raw, r.ctx));
    } catch {
      /* an answer today's rules cannot read is counted as unreadable below */
    }
  }
  const base = { id: r.id, kind: r.kind };
  if (!judged.length) return { ...base, state: 'unreadable', confidence: null, flags: [], fields: {}, danger: false, drift: false };
  // Same order as extract.ts: the first read decides; a second (stronger) read only when the first was held.
  let best = judged[0]!;
  let state: 'auto_approved' | 'needs_review' = judgedPasses(best, r.threshold) ? 'auto_approved' : 'needs_review';
  const second = judged[1];
  if (state === 'needs_review' && second) {
    if (judgedPasses(second, r.threshold)) {
      best = second;
      state = 'auto_approved';
    } else if (second.critical.length < best.critical.length || (second.critical.length === best.critical.length && judgedConfidence(second) > judgedConfidence(best))) best = second;
  }
  // Context flags (caption, duplicates, direction, party…) are carried over; a critical one holds the entry.
  const carried = r.flags.filter((f) => !RULE_FLAGS.has(f));
  if (carried.some((f) => FLAG_META[f as FlagCode]?.severity !== 'warning')) state = 'needs_review';
  const read = readValues(best);
  const fields: Record<string, FieldOutcome> = {};
  for (const f of COMPARED[r.kind]) {
    const same = norm(read[f]) === norm(r.final[f]);
    const corrected = r.corrected.includes(f);
    fields[f] = same ? (corrected ? 'fixed_by_rules' : 'agree') : corrected ? 'misread' : 'changed_since';
  }
  const wasAuto = r.firstState === 'auto_approved';
  return {
    ...base,
    state,
    confidence: judgedConfidence(best),
    flags: [...new Set([...best.flags, ...carried])],
    fields,
    danger: state === 'auto_approved' && r.corrected.some((f) => COMPARED[r.kind].includes(f)),
    drift: (r.firstState === 'auto_approved' || r.firstState === 'needs_review') && wasAuto !== (state === 'auto_approved'),
  };
}

export interface ReplaySummary {
  entries: number;
  unreadable: number;
  fields: { field: string; label: string; n: number; agree: number; misread: number; fixedByRules: number; changedSince: number; agreement: number }[];
  auto: number;
  danger: string[]; // entry ids
  drift: { toAuto: string[]; toReview: string[] };
}

export function replaySummary(results: ReplayResult[]): ReplaySummary {
  const ok = results.filter((r) => r.state !== 'unreadable');
  const names = [...new Set([...COMPARED.screenshot, ...COMPARED.bill])];
  const fields = names.map((field) => {
    const outs = ok.map((r) => r.fields[field]).filter((x): x is FieldOutcome => !!x);
    const c = (o: FieldOutcome) => outs.filter((x) => x === o).length;
    const agree = c('agree') + c('fixed_by_rules');
    return { field, label: FIELD_LABEL[field] ?? field, n: outs.length, agree, misread: c('misread'), fixedByRules: c('fixed_by_rules'), changedSince: c('changed_since'), agreement: outs.length ? agree / outs.length : 1 };
  }).filter((f) => f.n);
  return {
    entries: results.length,
    unreadable: results.length - ok.length,
    fields,
    auto: ok.filter((r) => r.state === 'auto_approved').length,
    danger: ok.filter((r) => r.danger).map((r) => r.id),
    drift: { toAuto: ok.filter((r) => r.drift && r.state === 'auto_approved').map((r) => r.id), toReview: ok.filter((r) => r.drift && r.state === 'needs_review').map((r) => r.id) },
  };
}

/** One firm's AI-read entries of the window that kept the AI's saved answers, ready to replay. */
export async function firmReplayRows(firmId: string, now = new Date()): Promise<ReplayRow[]> {
  const since = new Date(now.getTime() - WINDOW_DAYS * 86_400_000);
  return withFirm(firmId, async (tx) => {
    const [f] = await tx.select({ settings: firms.settings }).from(firms).where(eq(firms.id, firmId));
    if (!f) return [];
    const rows = await tx
      .select({ t: transactions, messageTs: captures.messageTs, clientName: clients.name, clientGstin: clients.gstin })
      .from(transactions)
      .leftJoin(captures, eq(captures.id, transactions.captureId))
      .leftJoin(clients, eq(clients.id, transactions.clientId))
      .where(and(eq(transactions.firmId, firmId), isNotNull(transactions.extractionRaw), inArray(transactions.source, ['screenshot', 'bill']), gte(transactions.createdAt, since), notInArray(transactions.reviewState, ['rejected', 'duplicate'])));
    const read = rows.filter((r) => isAiModel(r.t.modelUsed) && Array.isArray((r.t.extractionRaw as { attempts?: unknown } | null)?.attempts));
    if (!read.length) return [];
    const edits = await tx
      .select({ txnId: transactionEdits.transactionId, field: transactionEdits.field, old: transactionEdits.oldValue, new: transactionEdits.newValue })
      .from(transactionEdits)
      .where(and(eq(transactionEdits.firmId, firmId), gte(transactionEdits.createdAt, since)))
      .orderBy(transactionEdits.createdAt);
    const corrected = new Map<string, Set<string>>();
    const firstState = new Map<string, string>();
    for (const e of edits) {
      if (e.field === 'review_state') {
        if (!firstState.has(e.txnId) && e.old) firstState.set(e.txnId, e.old);
      } else if ((e.old ?? '') !== (e.new ?? '')) (corrected.get(e.txnId) ?? corrected.set(e.txnId, new Set()).get(e.txnId)!).add(e.field);
    }
    const s = f.settings;
    return read.map(({ t, messageTs, clientName, clientGstin }) => ({
      id: t.id,
      kind: t.source === 'bill' ? ('bill' as const) : ('screenshot' as const),
      attempts: (t.extractionRaw as { attempts: unknown[] }).attempts,
      ctx: { messageTs: messageTs ?? t.createdAt, tz: s.timezone, maxAmountPaise: s.max_amount_paise, clientName, clientGstin },
      threshold: s.auto_approve_threshold,
      firstState: firstState.get(t.id) ?? t.reviewState,
      flags: t.validationFlags,
      final: { amountPaise: t.amountPaise, txnAt: t.txnAt, utr: t.utr, upiTxnId: t.upiTxnId, provider: t.provider, txnStatus: t.txnStatus, payerName: t.payerName, payerVpa: t.payerVpa, payeeName: t.payeeName, payeeVpa: t.payeeVpa, direction: t.direction, billNo: t.billNo },
      corrected: [...(corrected.get(t.id) ?? [])],
    }));
  });
}
