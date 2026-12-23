/** GSTR-1 from invoices entered off their documents: HSN summary, place of supply, and the client's GSTIN on its Books. */
import { afterAll, expect, it, vi } from 'vitest';
import { clients, closeAppDb, deCompanies, eq, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { insertEntry } from '@ledgerlens/server';
import { booksSync } from './processors/books-sync';
vi.mock('server-only', () => ({}));
afterAll(() => closeAppDb());

it('the codes, the home state and the GSTIN reach the return', async () => {
  const { firmId } = await makeFirm();
  const { clientId } = await makeGroup(firmId, { clientName: 'Nila Tiles' });
  await withFirm(firmId, async (tx) => {
    await tx.update(clients).set({ gstin: '33AAACL1234F1Z5' }).where(eq(clients.id, clientId));
    const sale = (billNo: string, partyName: string, taxablePaise: number, taxPaise: number, hsn: { hsn: string; taxablePaise: number }[], billKind: 'sale' | 'sale_return' = 'sale') =>
      insertEntry(tx, { firmId, clientId, source: 'manual', amountPaise: taxablePaise + 2 * taxPaise, txnAt: new Date('2026-10-10T06:30:00Z'), direction: billKind === 'sale' ? 'inflow' : 'outflow', partyName, billNo, billKind, reviewState: 'auto_approved',
        billTax: { partyGstin: null, taxablePaise, cgstPaise: taxPaise, sgstPaise: taxPaise, igstPaise: null, hsn } }, null);
    await sale('A1', 'Suresh', 100_001, 9_000, [{ hsn: '69072100', taxablePaise: 60_001 }, { hsn: '69072200', taxablePaise: 40_000 }]);
    await sale('A2', 'Yamuna', 50_000, 4_500, [{ hsn: '69072100', taxablePaise: 50_000 }]);
    // Codes that do not cover the invoice (its value was corrected since) are left out, never stretched to fit.
    await sale('A3', 'Mala', 20_000, 1_800, [{ hsn: '69072100', taxablePaise: 9_000 }]);
    await sale('C1', 'Yamuna', 10_000, 900, [{ hsn: '69072100', taxablePaise: 10_000 }], 'sale_return');
  });
  expect(await booksSync(firmId, clientId)).toMatchObject({ posted: 4, failed: 0 });
  const [co] = await withFirm(firmId, (tx) => tx.select().from(deCompanies).where(eq(deCompanies.clientId, clientId)));
  expect(co!.gstin).toBe('33AAACL1234F1Z5');
  const M = '@ledgerlens/modules/data-entry/server';
  const { inBooks } = await import(`${M}/autoBooks`), { gstr1 } = await import(`${M}/engine/gst`);
  const r = await inBooks(firmId, () => gstr1(co!.id, '2026-10-01', '2026-10-31'));
  expect(r.hsn.map((h: { hsnCode: string; rateBp: number; taxableValuePaise: number; cgstPaise: number; sgstPaise: number }) => [h.hsnCode, h.rateBp, h.taxableValuePaise, h.cgstPaise, h.sgstPaise])).toEqual([
    ['69072100', 1800, 100_001, 9_000, 9_000], ['69072200', 1800, 40_000, 3_600, 3_600],
  ]);
  expect(r.b2cs.map((x: { placeOfSupply: string }) => x.placeOfSupply)).toEqual(['33', '33', '33']);
  expect(r.exceptions).toEqual([]);
});
