import { expect, it } from 'vitest';
import type { InvoiceRaw } from '@ledgerlens/core/invoice-rows';
import { commonGstin } from './processors/tally';

const ME = '33AAAAA1111A1Z5', V = ['29BBBBB2222B1Z4', '27CCCCC3333C1Z3', '24DDDDD4444D1Z2'];
const bill = (seller: string, buyer: string, buyerName = '', note = false) => ({ seller_gstin: seller, seller_name: '', buyer_gstin: buyer, buyer_name: buyerName, is_credit_or_debit_note: note }) as unknown as InvoiceRaw;

it('the GSTIN on every bill with three different other parties is the business’s own, on either side', () => {
  expect(commonGstin([bill(ME, '', 'Ravi'), bill(ME, V[0]!), bill(ME, '', 'Mani')])).toBe(ME);
  expect(commonGstin(V.map((v) => bill(v, ME)))).toBe(ME);
});
it('says nothing when it could be the supplier, a bill does not fit, or there are too few parties', () => {
  expect(commonGstin([bill(V[0]!, ME), bill(V[0]!, ME), bill(V[0]!, ME)])).toBeNull();
  expect(commonGstin([bill(ME, V[0]!), bill(ME, V[1]!), bill(V[2]!, V[0]!)])).toBeNull();
  expect(commonGstin([bill(ME, '', 'Ravi'), bill(ME, '', 'Ravi'), bill(ME, '', 'Ravi')])).toBeNull();
  expect(commonGstin([bill(ME, V[0]!), bill(ME, V[1]!)])).toBeNull();
  expect(commonGstin([])).toBeNull();
});
