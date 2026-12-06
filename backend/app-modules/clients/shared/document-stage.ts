/**
 * Where a Client Document stands in the accounting, in one word — worked out from what the pipeline recorded, never
 * "done" just because it was read: a document is Posted only when every entry from it is in Books.
 */
export type DocStage =
  | 'uploaded' | 'reading' | 'extracted' | 'validation_required' | 'missing_information' | 'duplicate'
  | 'awaiting_approval' | 'posted' | 'failed' | 'not_accounting' | 'checked' | 'recheck' | 'correction'
  | 'pending_match' | 'matched' | 'reconciled' | 'reference';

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
};

export interface StageInput {
  status: string;
  reason?: string | null;
  result?: { entries?: number; duplicates?: number; note?: string; opening?: unknown; held?: boolean; pending?: boolean; matched?: number; filed?: 'reference' | 'reconciled' | 'matched' } | null;
  statement?: { parseStatus: string } | null;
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
    if (st.parseStatus === 'parsed') return 'posted';
    if (st.parseStatus === 'queued' || st.parseStatus === 'extracting') return 'reading';
    return 'missing_information'; // columns, account, password or key needed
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
  return 'not_accounting';
}
