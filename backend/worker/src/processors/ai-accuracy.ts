/**
 * How accurate the AI reading really is, measured from what people corrected (no AI is called, nothing is re-read).
 * Every edit to an entry is kept in transaction_edits; an edit to a field the AI read (amount, date, UTR, names…)
 * means the reading was wrong there. Per firm, over the last WINDOW_DAYS:
 * - accuracy of each read field;
 * - how many auto-approved entries were later corrected (the number that decides the auto-approve level);
 * - correction rate per confidence band → the lowest auto-approve level whose entries were almost never corrected.
 * Once a month platform admins are emailed the firms whose auto-approved entries are corrected too often.
 */
import { and, eq, firms, gte, inArray, isNotNull, notInArray, system, transactionEdits, transactions, withFirm } from '@ledgerlens/db';
import { logger } from '@ledgerlens/server';
import { alertAdmins } from '../ops/runs';

export const WINDOW_DAYS = 90;
/** Corrected share of auto-approved entries above which a firm's level is too low. */
export const MAX_AUTO_CORRECTED = 0.05;
/** Corrected share a confidence band may have and still be auto-approved. */
export const BAND_OK = 0.02;
/** Fewer entries than this tell nothing yet. */
export const MIN_SAMPLE = 30;
/** A confidence band with fewer entries than this cannot vouch for itself: a lower level is never suggested from it. */
export const MIN_BAND_SAMPLE = 20;

/**
 * Entries the AI read (a Claude model, or the mock reader standing in for it in dev/tests). Rules, registers, Tally
 * text, cash books, payment lists, client replies and exact-duplicate copies are not AI reading and are not counted.
 */
export const isAiModel = (model: string | null | undefined) => !!model && (/^claude-/i.test(model) || model === 'mock');

/** Read fields and their names in words (party, narration and account are bookkeeping choices, not reading). */
export const READ_FIELDS: Record<string, string> = {
  amountPaise: 'Amount', txnAt: 'Date', utr: 'UTR', upiTxnId: 'UPI transaction id', provider: 'App', txnStatus: 'Status',
  payerName: 'Payer name', payerVpa: 'Payer UPI id', payeeName: 'Payee name', payeeVpa: 'Payee UPI id', direction: 'Paid / received',
};
export const BANDS = [0.8, 0.85, 0.9, 0.95] as const;

export interface ReadEntry {
  kind: 'bill' | 'screenshot';
  confidence: number | null;
  auto: boolean;
  corrected: string[]; // read fields a person changed
}

export interface AccuracyReport {
  entries: number;
  byKind: Record<'bill' | 'screenshot', number>;
  fields: { field: string; label: string; corrected: number; accuracy: number }[];
  auto: { n: number; corrected: number; rate: number };
  bands: { from: number; n: number; corrected: number; rate: number }[];
  /** Lowest level at which every band from there up was corrected at most BAND_OK; null = not enough data. */
  suggestedThreshold: number | null;
}

const pct = (a: number, b: number) => (b ? a / b : 0);

/** Pure: the report for a set of read entries. */
export function accuracyReport(rows: ReadEntry[]): AccuracyReport {
  const n = rows.length;
  const fields = Object.entries(READ_FIELDS).map(([field, label]) => {
    const corrected = rows.filter((r) => r.corrected.includes(field)).length;
    return { field, label, corrected, accuracy: n ? 1 - corrected / n : 1 };
  });
  const auto = rows.filter((r) => r.auto);
  const autoCorrected = auto.filter((r) => r.corrected.length).length;
  const bands = BANDS.map((from, i) => {
    const to = BANDS[i + 1] ?? 1.0001;
    const inBand = rows.filter((r) => r.confidence != null && r.confidence >= from && r.confidence < to);
    const corrected = inBand.filter((r) => r.corrected.length).length;
    return { from, n: inBand.length, corrected, rate: pct(corrected, inBand.length) };
  });
  // Walk down from the top band while the bands stay clean; the level is where the clean run starts.
  let suggestedThreshold: number | null = null;
  let seen = 0;
  for (let i = bands.length - 1; i >= 0; i--) {
    const b = bands[i]!;
    if (b.n && (b.rate > BAND_OK || b.n < MIN_BAND_SAMPLE)) break;
    seen += b.n;
    if (b.n && seen >= MIN_SAMPLE) suggestedThreshold = b.from;
  }
  return {
    entries: n,
    byKind: { bill: rows.filter((r) => r.kind === 'bill').length, screenshot: rows.filter((r) => r.kind === 'screenshot').length },
    fields,
    auto: { n: auto.length, corrected: autoCorrected, rate: pct(autoCorrected, auto.length) },
    bands,
    suggestedThreshold,
  };
}

/** The AI-read entries of one firm in the window, with the read fields people corrected. */
export async function firmReadEntries(firmId: string, now = new Date()): Promise<ReadEntry[]> {
  const since = new Date(now.getTime() - WINDOW_DAYS * 86_400_000);
  return withFirm(firmId, async (tx) => {
    const txns = await tx
      .select({ id: transactions.id, billKind: transactions.billKind, conf: transactions.overallConfidence, state: transactions.reviewState, model: transactions.modelUsed })
      .from(transactions)
      .where(and(eq(transactions.firmId, firmId), isNotNull(transactions.modelUsed), gte(transactions.createdAt, since), notInArray(transactions.reviewState, ['rejected', 'duplicate'])));
    const read = txns.filter((t) => isAiModel(t.model));
    if (!read.length) return [];
    const edits = await tx
      .select({ txnId: transactionEdits.transactionId, field: transactionEdits.field, old: transactionEdits.oldValue, new: transactionEdits.newValue })
      .from(transactionEdits)
      .where(and(eq(transactionEdits.firmId, firmId), gte(transactionEdits.createdAt, since), inArray(transactionEdits.field, Object.keys(READ_FIELDS))));
    const byTxn = new Map<string, Set<string>>();
    // An edit that left the value as it was is no correction.
    for (const e of edits) if ((e.old ?? '') !== (e.new ?? '')) (byTxn.get(e.txnId) ?? byTxn.set(e.txnId, new Set()).get(e.txnId)!).add(e.field);
    // "Auto" is how it was first decided: an approve/reject later is recorded as a review_state edit.
    const firstState = new Map<string, string>();
    const stateEdits = await tx
      .select({ txnId: transactionEdits.transactionId, old: transactionEdits.oldValue, at: transactionEdits.createdAt })
      .from(transactionEdits)
      .where(and(eq(transactionEdits.firmId, firmId), gte(transactionEdits.createdAt, since), eq(transactionEdits.field, 'review_state')))
      .orderBy(transactionEdits.createdAt);
    for (const s of stateEdits) if (!firstState.has(s.txnId) && s.old) firstState.set(s.txnId, s.old);
    return read.map((t) => ({
      kind: t.billKind ? ('bill' as const) : ('screenshot' as const),
      confidence: t.conf != null && Number.isFinite(t.conf) ? t.conf : null,
      auto: (firstState.get(t.id) ?? t.state) === 'auto_approved',
      corrected: [...(byTxn.get(t.id) ?? [])],
    }));
  });
}

/** Lines for the admins: firms whose auto-approved entries were corrected too often (empty: nothing to say). */
export function accuracyAlertLines(firmsReports: { name: string; level: number; r: AccuracyReport }[]): string[] {
  const out: string[] = [];
  for (const { name, level, r } of firmsReports) {
    if (r.auto.n < MIN_SAMPLE || r.auto.rate <= MAX_AUTO_CORRECTED) continue;
    const worst = [...r.fields].sort((a, b) => b.corrected - a.corrected)[0];
    const hint = r.suggestedThreshold && r.suggestedThreshold > level ? ` Raise the auto-approve level from ${level} to ${r.suggestedThreshold} (Settings).` : ' Raise the auto-approve level (Settings).';
    out.push(`${name}: ${Math.round(r.auto.rate * 100)}% of auto-approved entries were corrected later (${r.auto.corrected} of ${r.auto.n}); most often ${worst?.label ?? 'a field'}.${hint}`);
  }
  return out;
}

export async function aiAccuracyCheck(now = new Date(), opts: { firmIds?: string[]; email?: boolean } = {}) {
  const out: { firmId: string; name: string; level: number; r: AccuracyReport }[] = [];
  for (const firmId of opts.firmIds ?? (await system.listFirmIds())) {
    const rows = await firmReadEntries(firmId, now);
    if (!rows.length) continue;
    const [f] = await withFirm(firmId, (tx) => tx.select({ name: firms.name, settings: firms.settings }).from(firms).where(eq(firms.id, firmId)));
    out.push({ firmId, name: f?.name ?? firmId, level: f?.settings.auto_approve_threshold ?? 0.9, r: accuracyReport(rows) });
  }
  const lines = accuracyAlertLines(out);
  if (lines.length) logger.warn({ lines }, 'AI accuracy: auto-approved entries corrected too often');
  if (lines.length && opts.email !== false)
    await alertAdmins('AI reading accuracy', `Measured from the corrections people made in the last ${WINDOW_DAYS} days:`, lines);
  return out;
}
