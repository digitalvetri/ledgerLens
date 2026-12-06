import { describe, expect, it } from 'vitest';
import { actionOf, readClarifications } from './clarifications';

describe('client clarifications', () => {
  it('reads any column names and wording', () => {
    const r = readClarifications([
      ['Client answers'],
      ['Document', 'Invoice No', 'What to do', 'Dt', 'Received from', 'Total', 'Tax type', 'Remarks'],
      ['bill.png', 'A/1', 'Use the correct total', '05/11/2026', 'X Ltd', '1,180.00', 'IGST', 'typo'],
      ['', '', 'explain', '20-11-2026', 'Y & Co', '500', '', 'cheque'],
      ['old.pdf', '', 'do not post', '', '', '', '', ''],
      ['x.jpg', '', 'hmm', '', '', '', '', ''],
    ]);
    expect(r.headerRow).toBe(1);
    expect(r.rows.map((c) => c.action)).toEqual(['correct', 'explain', 'ignore', null]);
    expect(r.rows[0]).toMatchObject({ file: 'bill.png', ref: 'A/1', date: '2026-11-05', amountPaise: 118000, gstType: 'igst', party: 'X Ltd' });
    expect(r.rows[1]).toMatchObject({ date: '2026-11-20', amountPaise: 50000, missing: [] });
    expect(r.rows[3]!.missing[0]).toMatch(/what to do/);
  });
  it('tells the action from the words used', () => {
    expect(actionOf('OK, genuine')).toBe('approve');
    expect(actionOf('Ignore — already posted')).toBe('ignore');
    expect(actionOf('Correct')).toBe('correct');
  });
});
