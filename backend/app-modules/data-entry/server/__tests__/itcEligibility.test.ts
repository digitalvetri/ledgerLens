import { describe, expect, it } from 'vitest'
import type { BookEntry } from '@ledgerlens/core/books-model'
import { itcVerdict } from '../itcEligibility'
import { accruedIncome, badDebtRecovered } from '../messageVouchers'

const bill = (narration: string, over: { party?: string; asset?: string; kind?: string; gst?: number } = {}) => ({
  id: 'x', narration, caption: null, partyName: over.party ?? 'Some Supplier', amountPaise: 118000, direction: 'out', source: 'bill',
  bill: { kind: over.kind ?? 'purchase', cgstPaise: over.gst ?? 9000, sgstPaise: over.gst ?? 9000, igstPaise: null, cessPaise: null, ...(over.asset ? { asset: true, assetName: over.asset } : {}) },
}) as unknown as BookEntry
const verdict = (e: BookEntry, clientName = 'Plain Manufacturing', reviewed = false, sells = '') => itcVerdict(e, { clientName, sells, reviewed })?.verdict ?? null

describe('s.17(5): may the input GST be claimed', () => {
  it.each([
    ['Maruti Swift car', 'blocked'], ['Honda Activa scooter', 'blocked'], ['cab hire', 'blocked'], ['7 seater vehicle', 'blocked'],
    ['Tata lorry', 'eligible'], ['goods vehicle', 'eligible'], ['26 seater bus', 'eligible'], ['vehicle', 'review'],
    ['restaurant bill', 'blocked'], ['outdoor catering', 'blocked'], ['factory canteen food', 'review'], ['tea and snacks', 'review'], ['diwali gifts', 'review'],
    ['health insurance', 'blocked'], ['club membership', 'blocked'], ['for personal use', 'blocked'],
    ['car charger', null], ['car parking shed roofing sheets', null], ['electric motor', null], ['steel rods', null], ['visiting cards', null], ['cardboard boxes', null],
    ['laptop no ITC', 'blocked'], ['tea powder ITC eligible', 'eligible'],
  ])('%s → %s', (words, want) => expect(verdict(bill(words))).toBe(want))

  it('what the client deals in decides the exceptions', () => {
    expect(verdict(bill('Swift car'), 'Sri Balaji Cars')).toBe('eligible')
    expect(verdict(bill('Swift car', { asset: 'Swift car' }), 'Sri Balaji Cars')).toBe('review')
    expect(verdict(bill('Innova car', { asset: 'Innova car' }), 'KPN Travels')).toBe('eligible')
    // Prepared food sold at 5% carries no input credit; at 18% it does; unknown until its own sales bills show the rate.
    const caterer = (gstOnSales: 'five' | 'more' | null) => itcVerdict(bill('outdoor catering'), { clientName: 'Annai Caterers', sells: '', reviewed: false, gstOnSales })?.verdict
    expect(caterer(null)).toBe('review')
    expect(caterer('five')).toBe('blocked')
    expect(caterer('more')).toBe('eligible')
    expect(verdict(bill('snacks'), 'Plain Traders', false, 'biscuits and snacks')).toBe('eligible')
  })
  it('a person’s approval settles a doubt, but does not unblock a car', () => {
    expect(verdict(bill('tea and snacks'), undefined, true)).toBe('eligible')
    expect(verdict(bill('Swift car'), undefined, true)).toBe('blocked')
  })
  it('a bill without GST, and a sale, are not touched', () => {
    expect(verdict(bill('Swift car', { gst: 0 }))).toBeNull()
    expect(verdict(bill('Swift car', { kind: 'sale' }))).toBeNull()
  })
})

const said = (narration: string) => ({ id: 'x', narration, caption: null, source: 'text', direction: 'out', bill: null, partyName: 'Kumar' }) as unknown as BookEntry
const owed = (head: string) => ({ kind: 'journal', journal: { dr: { name: head, under: 'Indirect Expenses' }, cr: { name: `${head} Payable`, under: 'Current Liabilities' } } }) as never
describe('words that mean income, and words that only look like it', () => {
  it.each(['income tax payable 5000', 'provision for interest on loan 5000', 'interest accrued on loan 5000', 'interest payable on deposits 900', 'rent payable 7000'])('%s stays an expense owed', (w) => expect(accruedIncome(said(w), owed('Interest'))).toBeNull())
  it.each(['bad debts written off 1300 Kumar', 'could not be recovered, bad debt 500 Kumar, not recovered', 'received 5000 from Kumar'])('%s is not a recovery', (w) => expect(badDebtRecovered(said(w), undefined)).toBe(false))
  it('a recovery', () => expect(badDebtRecovered(said('bad debts recovered from Kumar 3000'), undefined)).toBe(true))
})
