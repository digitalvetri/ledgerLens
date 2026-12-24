/**
 * Who gave money to whom. A short caption ("frnd help", "loan", "refund") does not say it; the way the money moved, as
 * the photo or the bank shows it, does. The two are read together here, before anything is posted: the same word is a
 * receipt on a deposit and a payment on a withdrawal, on the account that fits that side. Words that say the opposite of
 * what the bank shows, and words that leave the purpose open, are asked about, never guessed.
 */
import { interpretCaption } from '@ledgerlens/core/caption'
import type { AccountingIntent } from '@ledgerlens/core/caption-accounting'

type Ledger = { name: string; under: string }
export type Directed = { ledger: Ledger } | { meaning: AccountingIntent } | { ask: string; flag: string } | null

const LOANS = 'Loans (Liability)', ASSETS = 'Current Assets', LIABILITIES = 'Current Liabilities'
const FILL = new Set(('a an the my our his her their for to from by of as in on at with and rs inr rupees amount amt money cash upi gpay phonepe paytm neft imps bank online today yesterday given gave give paid pay sent send '
  + 'transfer transferred received recd got receive urgent small some sir bro').split(' '))
const HELP = new Set('help helped helping helps support friend friends frnd frnds frend frd friendly'.split(' '))
const LENDER = / (bank|finance|fincorp|finserv|finvest|nbfc|housing|bajaj|muthoot|manappuram|hdfc|icici|sbi|axis|kotak|cholamandalam|shriram) /

/** `text`: the words, lower case, one space around each. `who`: the other side, as printed or named. */
export function byDirection(text: string, direction: 'in' | 'out', who: string, find: (name: string) => Ledger | undefined): Directed {
  const is = (re: RegExp) => re.test(text)
  const names = new Set(who.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' '))
  // What is left when the money words and the person's own name are taken out: the purpose.
  const left = text.trim().split(' ').filter((w) => w && !/\d/.test(w) && !FILL.has(w) && !names.has(w))
  const only = (set: Set<string>) => left.length > 0 && left.every((w) => set.has(w))
  const moved = direction === 'in' ? 'received' : 'paid out'

  // ---- the words against the bank
  const gaveIt = is(/ (supplier|vendor|creditor) payments? | (loan|advance|refund|help|money|amount|amt|cash) (given|gave|paid|sent)(?! (by|from|back)) | (gave|sent) (to|him|her) /) && !is(/ (received|recd|got|return(ed)?|back|refund from) /)
  const gotIt = is(/ (customer|debtor) (collections?|receipts?) | collections? from | (loan|advance|help|money|amount|amt|cash) (received|recd|got) /) && !is(/ (returned|back|refund(ed)?|repaid|repayment) /)
  if ((direction === 'in' && gaveIt) || (direction === 'out' && gotIt))
    return { ask: `The message says the money was ${direction === 'in' ? 'given' : 'received'}, but the payment shows it was ${moved}: check which is right. Not posted`, flag: 'CAPTION_PURPOSE_MISMATCH' }

  // ---- loans: borrowed or lent, taken or given back
  if (is(/ loans? /) && !is(/ (emis?|instal?lments?|interest|principal|processing|fees?|charges?) /)) {
    if (!who) return { ask: 'The message does not name who the loan is with: add the name. Not posted', flag: 'PARTY_UNCLEAR' }
    const back = is(/ (repaid|repay|repayment|returned|return|back|closed|cleared|settled) /)
    if (direction === 'out' && !back && LENDER.test(` ${who.toLowerCase()} `))
      return { ask: 'Money paid to a lender is part loan and part interest: write the principal and the interest in the remarks, for example "principal 23000 interest 3000". Not posted', flag: 'LEDGER_UNCLEAR' }
    const name = `${who} Loan A/c`
    return { ledger: find(name) ?? { name, under: (direction === 'in') === back ? ASSETS : LOANS } }
  }

  // ---- help between people: owed to them or by them until it is settled, no income and no expense
  if (only(HELP)) {
    if (!who) return { ask: 'The message does not name who gave or took the money: add the name. Not posted', flag: 'PARTY_UNCLEAR' }
    return { ledger: find(who) ?? { name: who, under: direction === 'in' ? LIABILITIES : ASSETS } }
  }
  if (only(new Set(['reimbursement', 'reimbursements', 'reimbursed', 'reimburse'])))
    return { ask: 'The message does not say which expense this reimbursement is for: write it in the remarks. Not posted', flag: 'LEDGER_UNCLEAR' }

  // ---- whose account a bare word is on, by the side the money moved
  const party = (payFor: 'customer' | 'supplier'): Directed => ({ meaning: { kind: direction === 'in' ? 'receipt' : 'payment', sure: true, payFor, needsParty: true } })
  if (only(new Set(['refund', 'refunded', 'refunds']))) return party(direction === 'in' ? 'supplier' : 'customer')
  if (direction === 'in' && is(/ (customer|debtor) (collections?|payments?|receipts?) /) && left.every((w) => /^(customer|debtor|collections?|payments?|receipts?)$/.test(w))) return party('customer')
  if (direction === 'out' && only(new Set(['capital']))) return { ledger: find('capital a/c') ?? find('capital account') ?? { name: 'Capital A/c', under: 'Capital Account' } }

  // ---- "paid to Asha": who, but not what for
  if (direction === 'out' && !left.length && who && is(/ (paid|given|gave|sent|transferred|transfer) to /)) {
    const theirs = find(who)
    if (theirs && !/income|expense/i.test(theirs.under)) return { ledger: theirs }
    return { ask: `The message says ${who} was paid, but not what for: write it in the remarks. Not posted`, flag: 'LEDGER_UNCLEAR' }
  }
  return null
}

/** Words that mean one thing when money comes in and another when it goes out, and do not say which it was. */
export function needsDirection(caption: string | null | undefined): boolean {
  const t = ` ${(caption ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `
  if (!/ (help|helped|friends?|frnds?|frend|frd|loans?|advance|adv|refund|refunded|returned|return|reimbursements?|reimbursed|transfer|transferred|capital) /.test(t)) return false
  return !interpretCaption(caption, [], [])?.direction && !/ (received|recd|got|given|gave|paid|sent) /.test(t)
}
