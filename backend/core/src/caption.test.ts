import { describe, expect, it } from 'vitest';
import { captionChecks, captionContext, interpretCaption } from './caption';

const companies = [{ name: 'Lens Works Pvt Ltd', own: true }, { name: 'Kovai Mills', own: false }];
const read = (s: string) => interpretCaption(s, companies)!;

describe('reading a caption (rules only)', () => {
  it('company, purpose, party, amount and reference', () => {
    expect(read('Lens Works office rent payment to Ravi')).toMatchObject({ company: 'Lens Works Pvt Ltd', party: 'Ravi', head: { name: 'Rent' }, purpose: 'office rent payment', amounts: [] });
    expect(read('Lens Works paid Ravi for electrical repair')).toMatchObject({ party: 'Ravi', direction: 'out', head: { name: 'Repairs & Maintenance' } });
    expect(read('received from Kovai Mills 12,000 for sale')).toMatchObject({ party: 'Kovai Mills', otherCompany: null, direction: 'in', amountPaise: 1_200_000 });
    expect(read('Kovai Mills rent paid')).toMatchObject({ company: null, otherCompany: 'Kovai Mills' });
    expect(read('Inv 2231')).toMatchObject({ amounts: [], reference: '2231' });
    // "<someone> paid": the client is not the one paying — not read as money out (the attachment decides).
    expect(read('Kumar Yarns paid for invoice VT/101').direction).toBeNull();
    expect(read('we paid Kumar Yarns for yarn').direction).toBe('out');
    expect(read('Kovai Mills rent paid').direction).toBe('out');
    expect(read('Lens Works paid to Ravi').direction).toBe('out');
    expect(read('Flat 203 rent for Nov 12')).toMatchObject({ amounts: [] });
    expect(read('rent Rs.4,500 on 12/11/2026 utr 123456789012')).toMatchObject({ amounts: [450_000], reference: '123456789012' });
    expect(interpretCaption('  ', companies)).toBeNull();
  });

  it('caption vs attachment: amount, person, purpose; the purpose never keeps the recipient', () => {
    const ev = { amountPaise: 500_000, direction: 'outflow' as const, parties: ['Ravi Kumar', 'ravikumar@okaxis'] };
    expect(captionChecks(read('rent 5000 to Ravi'), ev).flags).toEqual([]);
    expect(captionChecks(read('rent 6000 to Ravi'), ev).flags).toEqual(['CAPTION_AMOUNT_MISMATCH']);
    expect(captionChecks(read('rent 4500 + maintenance 500'), ev).flags).toEqual([]);
    expect(captionChecks(read('rent paid to Suresh'), ev).flags).toEqual(['CAPTION_PARTY_MISMATCH']);
    expect(captionChecks(read('rent received'), ev).flags).toEqual(['CAPTION_PURPOSE_MISMATCH']);
    expect(captionChecks(read('rent'), { ...ev, note: 'electricity bill' }).flags).toEqual(['CAPTION_PURPOSE_MISMATCH']);
    expect(captionChecks(read('sale'), { ...ev, billKind: 'purchase' }).flags).toEqual(['CAPTION_PURPOSE_MISMATCH']);
    expect(captionChecks(read('Ravi Kumar'), ev)).toMatchObject({ flags: [], purpose: null });
  });

  it('the caption goes to the AI as context only', () => {
    expect(captionContext(null)).toBeNull();
    expect(captionContext('rent to Ravi')).toMatch(/never take them from the message/);
  });
});
