/**
 * Where a Client Document stands in the accounting, in one word — worked out from what the pipeline recorded, never
 * "done" just because it was read: a document is Posted only when every entry from it is in Books.
 */
export type DocStage =
  | 'uploaded' | 'reading' | 'extracted' | 'validation_required' | 'missing_information' | 'duplicate'
  | 'awaiting_approval' | 'posted' | 'failed' | 'not_accounting' | 'checked' | 'recheck' | 'correction'
  | 'pending_match' | 'matched' | 'reconciled' | 'reference'
  // a bank statement's own steps
  | 'statement_read' | 'matching' | 'partially_reconciled' | 'statement_reconciled' | 'awaiting_clarification';

export const STAGE_LABEL: Record<DocStage, { label: string; tone: 'neutral' | 'ok' | 'warn' | 'bad' | 'info' }> = {
  uploaded: { label: 'Uploaded', tone: 'info' },
  reading: { label: 'Reading', tone: 'info' },
  extracted: { label: 'Extracted — posting', tone: 'info' },
  validation_required: { label: 'Validation required', tone: 'warn' },
  missing_information: { label: 'Missing information', tone: 'warn' },
  duplicate: { label: 'Duplicate', tone: 'neutral' },
  awaiting_approval: { label: 'Awaiting approval', tone: 'warn' },
  posted: { label: 'Posted', tone: 'ok' },
  failed: { label: 'Processing failed', tone: 'bad' },
  not_accounting: { label: 'Filed (no entry needed)', tone: 'neutral' },
  checked: { label: 'Checked by hand', tone: 'neutral' },
  recheck: { label: 'Recheck — clearer copy needed', tone: 'warn' },
  correction: { label: 'Held — correction needed', tone: 'warn' },
  pending_match: { label: 'Waiting — matched when the bank statement arrives', tone: 'info' },
  matched: { label: 'Matched — no new entry', tone: 'ok' },
  reconciled: { label: 'Reconciled with Books', tone: 'ok' },
  reference: { label: 'Kept as supporting document', tone: 'neutral' },
  statement_read: { label: 'Read — no new lines', tone: 'neutral' },
  matching: { label: 'Read — matching', tone: 'info' },
  partially_reconciled: { label: 'Partially reconciled', tone: 'warn' },
  statement_reconciled: { label: 'Reconciled — posting', tone: 'info' },
  awaiting_clarification: { label: 'Awaiting clarification', tone: 'warn' },
};

/** A statement's lines: how many, and how far they got. */
export interface StatementLines {
  total: number;
  /** nothing matched it: no entry, or only the statement's own, waiting with no voucher */
  unexplained: number;
  /** its entry waits in Review / for a correction */
  held: number;
  /** posted only to a "not known" ledger (Suspense A/c, Bank not known yet): the party / account is still to be said */
  unknown: number;
  /** its entry is in Books on a known ledger */
  posted: number;
  /** set aside by a rule (own-account sweep…) with no entry: needs none */
  ignored?: number;
}

/** What is still open on a statement, in words ('' when nothing is). */
export function statementOutstanding(l: StatementLines | null | undefined): string {
  if (!l || !l.total) return '';
  const open = [
    l.unexplained ? `${l.unexplained} not matched` : '',
    l.held ? `${l.held} waiting for review` : '',
    l.unknown ? `${l.unknown} on Suspense / unknown bank` : '',
  ].filter(Boolean);
  return `${l.posted} of ${l.total} lines in Books${l.ignored ? ` · ${l.ignored} set aside (no entry needed)` : ''}${open.length ? ` · ${open.join(' · ')}` : ''}`;
}

export interface StageInput {
  status: string;
  reason?: string | null;
  result?: { entries?: number; duplicates?: number; note?: string; opening?: unknown; held?: boolean; pending?: boolean; matched?: number; filed?: 'reference' | 'reconciled' | 'matched' } | null;
  statement?: { parseStatus: string; status?: string; lines?: StatementLines | null } | null;
  books?: { entries: number; review: number; posted: number; failed: number; missing?: number; recheck?: number; held?: number } | null;
}

export function documentStage(d: StageInput): DocStage {
  if (d.status === 'uploaded') return 'uploaded';
  if (d.status === 'reading') return 'reading';
  // Could not be read (blurred, stained, cut off): a clearer copy is asked for — Recheck, not a failure.
  if (d.status === 'cant_read') return /missing: upload it again|damaged or unsupported/i.test(d.reason ?? '') ? 'failed' : 'recheck';
  if (d.status === 'checked') return 'checked';
  const st = d.statement;
  if (st) {
    if (st.parseStatus === 'failed') return 'failed';
    if (st.parseStatus === 'queued' || st.parseStatus === 'extracting') return 'reading';
    if (st.parseStatus !== 'parsed') return 'awaiting_clarification'; // columns, account, password or key needed
    // Read is not posted: Posted only when every line is explained and in Books on a known ledger.
    const l = st.lines;
    if (!l) return st.status === 'reconciled' ? 'statement_reconciled' : 'matching';
    if (!l.total) return 'statement_read';
    if (st.status !== 'reconciled') return 'matching';
    if (l.unexplained || l.held || l.unknown) return 'partially_reconciled';
    if (l.posted + (l.ignored ?? 0) < l.total) return 'statement_reconciled';
    return 'posted';
  }
  const b = d.books;
  if (b && b.entries) {
    if (b.failed) return 'failed';
    if (b.recheck) return 'recheck';
    if (b.missing) return 'missing_information';
    if (b.held) return 'correction';
    if (b.review) return 'awaiting_approval';
    if (b.posted >= b.entries) return 'posted';
    return 'extracted';
  }
  if (d.result?.opening) return 'posted';
  if (d.result?.held) return 'missing_information';
  if (d.result?.pending) return 'pending_match';
  if (d.result?.filed === 'matched') return 'matched';
  if (d.result?.filed === 'reconciled') return 'reconciled';
  if (d.result?.filed === 'reference') return 'reference';
  if (d.result?.duplicates) return 'duplicate';
  if (d.status === 'needs_check') return 'validation_required';
  // Sorted but not worked out yet (the next step is queued or still running): never "filed".
  if (!d.result) return d.status === 'sorted' ? 'reading' : 'not_accounting';
  // A result with nothing done (no entry, no match, no reconciliation, no filing) is a failure: its note says why
  // (no AI key, the invoices could not be read, the register's columns were not found…) and what to do.
  if (!d.result.entries) return 'failed';
  return 'not_accounting';
}

/** How the reader's note names the sheets of a workbook it left out (worker: document-entries); always the note's last part. */
const NOT_READ = /(?:^|; )sheets? not read \(another kind or layout\): (.+)$/s;
const WHY = / \((no heading row|its headings are on different rows|no [^()]+ column)\)$/;

/**
 * The sheets of an Excel file that were not read, each as one line saying what to do ([] when the whole file was read),
 * and the note without them.
 */
export function sheetsNotRead(note: string | null | undefined): { lines: string[]; rest: string } {
  const m = NOT_READ.exec(note ?? '');
  if (!m) return { lines: [], rest: note ?? '' };
  // A comma inside a sheet's own reason or name-in-brackets does not end it.
  const lines = m[1]!.split(/, (?![^(]*\))/).map((s) => {
    const why = WHY.exec(s)?.[1];
    const name = why ? s.replace(WHY, '') : s;
    const add = !why ? '' : why === 'no heading row' ? 'add a heading row, then ' : why.startsWith('its') ? 'put its headings on one row, then ' : `add ${why.slice(3, -7).split(' or ').join(' and ')}, then `;
    return `${/\bsheet\s*\d*$/i.test(name) ? name : `${name} sheet`} not read: ${add}upload it as its own file`;
  });
  return { lines, rest: note!.slice(0, m.index) };
}
