/**
 * Manual import (Import / Backup): which new ledgers of a Ledgers file are really customers.
 *
 * A book whose ledger column holds a customer's name comes in as a new ledger under Indirect Incomes, so money the
 * customer pays would count as new income. The Vouchers file of the same import says who paid: a receipt whose
 * narration reads "received from <that very name>" names a party, not a head of income. Only then is the ledger put
 * under Sundry Debtors. Anything less certain keeps the group the file gives:
 *  - a head of income in the name or the narration (sales, commission, rent, interest…),
 *  - money that is not a customer's (loan, capital, deposit, refund…),
 *  - a ledger with any other kind of line, or a receipt that does not name it as the payer.
 */
export interface EvidenceLine { ledger?: unknown; voucher_type?: unknown; dr_cr?: unknown; narration?: unknown }

export const INCOME_GROUP = 'Indirect Incomes'
export const CUSTOMER_GROUP = 'Sundry Debtors'

const clean = (v: unknown) => String(v ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

/** Words that say what the money was: an income, or money that is not a customer paying a bill. */
const PURPOSE = /\b(sales?|scrap|commission|brokerage|interest|rent|rental|lease|dividend|discount|royalty|incentives?|subsidy|grant|donations?|gift|insurance|claim|fees?|income|service charges?|consult(ing|ancy)|misc|miscellaneous|other|others|loan|borrow(ed|ing)?|capital|drawings?|deposit|refund|returned|reimburse(ment|d)?|salary|wages|tax|gst|tds|cashback|profit|self|own)\b/
/** Words only a business's name carries: "Kumar Sales Corporation" is a party though it says "sales". */
const FIRM = /\b(pvt|private|ltd|limited|llp|traders?|trading|stores?|agency|agencies|enterprises?|corporation|corp|co|company|industries|brothers|bros|sons|textiles?|mart|associates|distributors?|suppliers|works)\b/

/** The narration says the money came from this very name. */
export function paidBy(name: string, narration: unknown): boolean {
  const n = clean(name)
  return n.length >= 3 && ` ${clean(narration)} `.includes(` from ${n} `)
}

/** Every line on this ledger is a receipt from the person / firm it is named after, and nothing says otherwise. */
export function isCustomerByReceipts(name: string, lines: readonly EvidenceLine[]): boolean {
  const n = clean(name)
  const mine = lines.filter((l) => clean(l.ledger) === n)
  if (!n || !mine.length || (PURPOSE.test(n) && !FIRM.test(n))) return false
  return mine.every((l) =>
    clean(l.voucher_type) === 'receipt' && clean(l.dr_cr) === 'cr' && paidBy(name, l.narration)
    && !PURPOSE.test(` ${clean(l.narration)} `.split(` ${n} `).join('  ')))
}

/** The ledger rows with each proven customer moved from Indirect Incomes to Sundry Debtors, and which rows moved. */
export function withCustomerGroups(rows: Record<string, unknown>[], lines: readonly EvidenceLine[] | undefined): { rows: Record<string, unknown>[]; moved: Set<number> } {
  const moved = new Set<number>()
  if (!lines?.length) return { rows, moved }
  const out = rows.map((r, i) => {
    if (clean(r.under ?? r.group) !== clean(INCOME_GROUP) || !isCustomerByReceipts(String(r.name ?? ''), lines)) return r
    moved.add(i)
    return { ...r, under: CUSTOMER_GROUP }
  })
  return { rows: out, moved }
}
