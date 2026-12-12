import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { and, closeAppDb, eq, transactions, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { holdKind, holdReason } from '@ledgerlens/core/validate';
import { heldForFix, inReviewQueue } from './review-filter';

/**
 * Review is only for what a person must interpret: handwriting (and possible duplicates / edited screenshots, plus the
 * maker-checker). A printed value that cannot be read goes to Recheck; a readable document whose figures do not hold
 * together is held for correction. Neither of those is a Review item, and neither posts.
 */
describe('which entries wait where', () => {
  it('sorts the flags: handwriting → Review, unreadable → Recheck, accounting → correction', () => {
    expect(holdKind(['HANDWRITTEN', 'INVOICE_TAX_MISMATCH'])).toBe('review');
    expect(holdKind(['UNREADABLE_PART'])).toBe('recheck');
    expect(holdKind(['LOW_CONF_FIELD', 'GST_SPLIT'])).toBe('recheck');
    expect(holdKind(['INVOICE_TAX_MISMATCH'])).toBe('correction');
    expect(holdKind(['INVOICE_SIDE_UNCLEAR'])).toBe('correction');
    expect(holdKind(['DATE_MISSING', 'GSTIN_FORMAT'])).toBeNull(); // warnings only: posts automatically
    expect(holdReason(['INVOICE_TAX_MISMATCH', 'DATE_MISSING'])).toBe('Taxable value + GST does not add up to the invoice total');
  });

  let firmId = '';
  let clientId = '';
  beforeAll(async () => {
    ({ firmId } = await makeFirm());
    ({ clientId } = await makeGroup(firmId, { clientName: 'Hold Co' }));
  });
  afterAll(async () => { await closeAppDb(); });

  const entry = (validationFlags: string[], reviewedBy: string | null = null) =>
    withFirm(firmId, async (tx) => {
      const [r] = await tx.insert(transactions).values({
        firmId, clientId, shortId: randomUUID().slice(0, 8), reviewState: 'needs_review', txnStatus: 'success', source: 'manual',
        txnAt: new Date('2026-11-12T06:30:00Z'), amountPaise: 11_800_00, direction: 'outflow', validationFlags, reviewedBy,
      }).returning({ id: transactions.id });
      return r!.id;
    });
  const inQueue = async (id: string) =>
    (await withFirm(firmId, (tx) => tx.select({ id: transactions.id }).from(transactions).where(and(eq(transactions.id, id), inReviewQueue())))).length > 0;

  it('an entry waiting for a person is always listed exactly once: in Review or in the held list', async () => {
    const isHeld = async (id: string) =>
      (await withFirm(firmId, (tx) => tx.select({ id: transactions.id }).from(transactions).where(and(eq(transactions.id, id), heldForFix())))).length > 0;
    for (const flags of [['HANDWRITTEN'], [], ['INVOICE_TAX_MISMATCH'], ['UNREADABLE_PART'], ['MULTI_TOTAL'], ['MULTI_AMOUNT'], ['DATE_MISSING']]) {
      const id = await entry(flags);
      expect([flags, (await inQueue(id)) !== (await isHeld(id))]).toEqual([flags, true]);
    }
    expect(await isHeld(await entry(['MULTI_TOTAL']))).toBe(true);
    expect(await isHeld(await entry(['MULTI_TOTAL'], 'someone'))).toBe(false);
  });

  it('the Review queue holds only handwriting, possible duplicates and maker-checker items', async () => {
    expect(await inQueue(await entry(['HANDWRITTEN']))).toBe(true);
    expect(await inQueue(await entry(['DUP_IMAGE_SIMILAR']))).toBe(true);
    expect(await inQueue(await entry([]))).toBe(true); // a staff edit waiting for a second person
    expect(await inQueue(await entry(['INVOICE_TAX_MISMATCH']))).toBe(false); // printed, figures wrong: held for correction
    expect(await inQueue(await entry(['UNREADABLE_PART']))).toBe(false); // Recheck
    expect(await inQueue(await entry(['PARTY_MISSING', 'DATE_MISSING']))).toBe(false);
    expect(await inQueue(await entry(['INVOICE_TAX_MISMATCH'], 'someone'))).toBe(true); // a person reopened it
  });
});
