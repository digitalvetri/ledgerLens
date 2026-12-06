import { describe, expect, it } from 'vitest';
import { documentStage } from '../shared/document-stage';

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
    expect(documentStage({ status: 'sorted', statement: { parseStatus: 'needs_mapping' } })).toBe('missing_information');
    expect(documentStage({ status: 'sorted', statement: { parseStatus: 'parsed' } })).toBe('posted');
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
});
