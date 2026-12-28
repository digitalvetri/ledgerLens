import { describe, expect, it } from 'vitest';
import { documentStage, sheetsNotRead } from '../shared/document-stage';

describe('document stage', () => {
  const b = (o: Partial<{ entries: number; review: number; posted: number; failed: number; missing: number }>) => ({ entries: 2, review: 0, posted: 0, failed: 0, missing: 0, ...o });
  it('read is not done: posted only when every entry is in Books', () => {
    expect(documentStage({ status: 'sorted', books: b({}) })).toBe('extracted');
    expect(documentStage({ status: 'sorted', books: b({ posted: 1 }) })).toBe('extracted');
    expect(documentStage({ status: 'sorted', books: b({ posted: 2 }) })).toBe('posted');
  });
  it('failures, missing facts and approvals come before "posted"', () => {
    expect(documentStage({ status: 'sorted', books: b({ posted: 1, failed: 1 }) })).toBe('failed');
    expect(documentStage({ status: 'sorted', books: b({ review: 1, missing: 1 }) })).toBe('missing_information');
    expect(documentStage({ status: 'sorted', books: b({ review: 1 }) })).toBe('awaiting_approval');
  });
  it('duplicates, unreadable files, statements and unsure types', () => {
    expect(documentStage({ status: 'sorted', result: { entries: 0, duplicates: 1 } })).toBe('duplicate');
    expect(documentStage({ status: 'cant_read', reason: 'Recheck: the photo is too blurred to read — send a clearer photo' })).toBe('recheck');
    expect(documentStage({ status: 'cant_read', reason: 'The file is missing: upload it again' })).toBe('failed');
    expect(documentStage({ status: 'sorted', statement: { parseStatus: 'needs_mapping' } })).toBe('awaiting_clarification');
    // Read is not posted: matching, partly reconciled, reconciled-posting, then posted only with every line in Books.
    const L = (o: Partial<{ total: number; unexplained: number; held: number; unknown: number; posted: number }>) => ({ total: 4, unexplained: 0, held: 0, unknown: 0, posted: 0, ...o });
    expect(documentStage({ status: 'sorted', statement: { parseStatus: 'parsed' } })).toBe('matching');
    expect(documentStage({ status: 'sorted', statement: { parseStatus: 'parsed', status: 'parsed', lines: L({}) } })).toBe('matching');
    expect(documentStage({ status: 'sorted', statement: { parseStatus: 'parsed', status: 'reconciled', lines: L({ total: 0 }) } })).toBe('statement_read');
    expect(documentStage({ status: 'sorted', statement: { parseStatus: 'parsed', status: 'reconciled', lines: L({ unexplained: 1, posted: 3 }) } })).toBe('partially_reconciled');
    expect(documentStage({ status: 'sorted', statement: { parseStatus: 'parsed', status: 'reconciled', lines: L({ unknown: 1, posted: 3 }) } })).toBe('partially_reconciled');
    expect(documentStage({ status: 'sorted', statement: { parseStatus: 'parsed', status: 'reconciled', lines: L({ held: 1, posted: 3 }) } })).toBe('partially_reconciled');
    expect(documentStage({ status: 'sorted', statement: { parseStatus: 'parsed', status: 'reconciled', lines: L({ posted: 2 }) } })).toBe('statement_reconciled');
    expect(documentStage({ status: 'sorted', statement: { parseStatus: 'parsed', status: 'reconciled', lines: L({ posted: 4 }) } })).toBe('posted');
    expect(documentStage({ status: 'needs_check' })).toBe('validation_required');
    expect(documentStage({ status: 'uploaded' })).toBe('uploaded');
  });
  it('match-only documents: waiting, matched, reconciled, kept', () => {
    expect(documentStage({ status: 'sorted', result: { pending: true } })).toBe('pending_match');
    expect(documentStage({ status: 'sorted', result: { filed: 'matched', matched: 2 } })).toBe('matched');
    expect(documentStage({ status: 'sorted', result: { filed: 'reconciled' } })).toBe('reconciled');
    expect(documentStage({ status: 'sorted', result: { filed: 'reference' } })).toBe('reference');
    expect(documentStage({ status: 'sorted', result: { held: true, pending: true } })).toBe('missing_information');
  });
  it('opening balances: Posted once set in Books, Missing information while held', () => {
    expect(documentStage({ status: 'sorted', result: { opening: { ledgers: 5, totalPaise: 1 } } })).toBe('posted');
    expect(documentStage({ status: 'sorted', result: { held: true, note: 'does not agree' } })).toBe('missing_information');
  });
  it('a failed read is never "filed": nothing done = failed with its reason; not worked out yet = reading', () => {
    expect(documentStage({ status: 'sorted', result: { note: 'No AI key (Settings → API keys): invoices not read' } })).toBe('failed');
    expect(documentStage({ status: 'sorted', result: { note: 'The invoices on this file could not be read' } })).toBe('failed');
    expect(documentStage({ status: 'sorted', result: { entries: 0, note: "The register's columns were not found" } })).toBe('failed');
    expect(documentStage({ status: 'sorted', result: null })).toBe('reading');
  });
});

describe('sheetsNotRead', () => {
  it('names each sheet left out and what to add', () => {
    const r = sheetsNotRead('84 entered from the register; sheets not read (another kind or layout): Purchase (no Date or Invoice no column), Sheet3 (no heading row), Payments');
    expect(r.rest).toBe('84 entered from the register');
    expect(r.lines).toEqual([
      'Purchase sheet not read: add Date and Invoice no, then upload it as its own file',
      'Sheet3 not read: add a heading row, then upload it as its own file',
      'Payments sheet not read: upload it as its own file',
    ]);
  });
  it('a file read whole has none', () => {
    expect(sheetsNotRead('4 entered')).toEqual({ lines: [], rest: '4 entered' });
    expect(sheetsNotRead(null)).toEqual({ lines: [], rest: '' });
  });
});
