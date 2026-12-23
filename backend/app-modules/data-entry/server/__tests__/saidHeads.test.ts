import { expect, it } from 'vitest'
import { boughtToKeep, saidHead } from '../saidHeads'

const ledger = (t: string, d: 'in' | 'out' = 'out') => { const s = saidHead(t, d, 'Ravi'); return s && 'ledger' in s ? s.ledger.name : s && 'meaning' in s ? (s.meaning.contra ? 'contra' : s.meaning.payFor) : s ? 'nothing' : null }

it.each([
  ['gst payment', 'GST Payable'], ['tds nov', 'TDS Payable'], ['Bank charges', 'Bank Charges'], ['interest paid', 'Interest Paid'], ['commission', 'Commission Paid'], ['jio recharge', 'Telephone Charges'],
  ['mobile bill 299', 'Telephone Charges'], ['carry bags', 'Packing Material'], ['Stationary', 'Printing & Stationery'], ['bike service', 'Repairs & Maintenance'], ['milk', 'Staff Welfare'], ['hotel stay', 'Travelling Expenses'],
  ['groceries for home', 'Drawings'], ['for my wife', 'Drawings'], ['my own use', 'Drawings'], ['goods', 'Purchases'], ['rice bags for resale', 'Purchases'], ['porul vaanginathu', 'Purchases'], ['misc', 'Miscellaneous Expenses'],
  ['fixed deposit', 'Fixed Deposit'], ['sip', 'Investments'], ['chit', 'Chit Fund'], ['credit card payment', 'Credit Card'], ['vatti kattinen', 'Interest Paid'], ['shop light bill', 'Electricity'], ['tyre change', 'Repairs & Maintenance'], ['fastag recharge', 'Travelling Expenses'],
  ['instagram promotion', 'Advertisement'], ['dress for kids', 'Drawings'], ['gave to mom', 'Drawings'], ['school fees for son', 'Drawings'], ['old balance', 'supplier'], ['due cleared', 'supplier'], ['atm', 'contra'], ['for shop', 'nothing'], ['wrong transfer', 'nothing'],
])('money out: "%s" → %s', (t, want) => expect(ledger(t)).toBe(want))
it.each([['interest received', 'Interest Received'], ['commission received', 'Commission Received'], ['own money added', 'Capital A/c'], ['repair work income', 'Service Income'], ['vithathu', 'Sales'], ['chit amount received', 'Chit Fund'], ['fd matured', 'Fixed Deposit'], ['father gave', 'Capital A/c'], ['partner capital', 'Capital A/c'], ['second installment', 'customer'], ['token amount', 'customer'], ['bill cleared', 'customer'], ['customer payment', 'customer'], ['kasu vanthuchu', 'nothing']])(
  'money in: "%s" → %s', (t, want) => expect(ledger(t, 'in')).toBe(want))
// One word more than is understood: left to the usual reading, never forced into an account.
it.each(['milk machine', 'interest to Ravi', 'packing work to Selvam', 'gst consultant fees', 'mobile purchase', 'Ravi appa', 'Amma Stores', 'chit fund office rent', 'training fees', 'bike purchase', 'rent', 'Kumar', '', 'paid', 'house rent'])('"%s" is not decided here', (t) => expect(ledger(t)).toBeNull())
it('settling an account needs the person', () => expect(saidHead('old balance', 'out', null)).toBeNull())

it('a thing bought to keep is told from a small cost, a repair and anything not understood', () => {
  const got = (t: string, rs = 45000) => boughtToKeep(t, rs * 100)
  expect(['laptop purchase', 'bought new printer for office', 'new cctv camera', 'bike purchase'].map((t) => got(t))).toEqual(['laptop', 'printer', 'cctv camera', 'bike'])
  expect(['laptop repair', 'printer ink purchase', 'new laptop service', 'car', 'purchase', 'laptop purchase from Ravi'].map((t) => got(t))).toEqual([null, null, null, null, null, null])
  expect(got('laptop bag purchase')).toBeNull()
  expect(got('chair purchase', 1200)).toBeNull()
})
