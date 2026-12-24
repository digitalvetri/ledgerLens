/**
 * Why was it bought? "Purchased" alone does not make a thing goods: tea for the staff, paper for the office and a laptop
 * are bought too. Words that plainly say it was used up are a cost, a thing kept for years is an asset, and only goods to
 * sell or make things from go to Purchases, where they are stock until sold. Words that say nothing but "purchase" are
 * asked about. Null: the message does not decide it here, and is read as usual.
 */
import { costSaid } from '@ledgerlens/core/cost-phrases'
import { buying, plainBuying } from './buyWords'
import { SMALL_ASSET_PAISE, keptThing, saidHead } from './saidHeads'

type Ledger = { name: string; under: string; like?: RegExp }
export type Purpose = { ledger: Ledger } | { asset: string } | { goods: true } | { unsaid: true } | null

const EXP = 'Indirect Expenses'
const BUY = / (purchas(e|ed|es|ing)|bought|buy|buying) /
const NOT_HERE = / (advances?|adv|loans?|emi|deposits?|refund(ed)?|returns?|returned|against|balance|due|dues|pending|previous|old|credit|settle(d|ment)?|orders?|ordered|invoices?|sold|home|house|wife|husband|son|daughter|kids?|family|personal) /
const STAFF = '(?:staffs?|employees?|workers?|labours?|labourers|team)'
const FOR_STAFF = new RegExp(` (?:for|to) (?:the |our |all )?${STAFF} | ${STAFF} `)
const CARE = / (refreshments?|foods?|tea|coffee|snacks?|lunch|dinner|breakfast|meals?|tiffin|biscuits?|sweets?|cakes?|uniforms?|gifts?|dress(es)?|shoes|helmets?|gloves|medicines?|first aid|id cards?|water( cans?| bottles?)?) /
const FOR_USE = / (for|in) (the |our )?(office|shop|factory|godown)( use| purpose)? | for (own|business|internal|daily) use | office (use|supplies|items|things|needs) /
/** Heads no ordinary trader buys to sell when the words are these. */
const PLAIN_COST = / (stationer(y|ies)|cleaning|house ?keeping|internet|broadband|wi ?fi|electricity|repairs?|repairing|refreshments?|diesel|petrol|fuel) /
const FILL = /^(purchas(e|ed|es|ing)|bought|buy|buying|new|for|the|a|an|of|to|from|at|in|on|and|our|my|we|is|was|paid|pay|payment|sent|amount|amt|rs|rupees|inr|bill|bills|today|yesterday|cash|upi|gpay|phonepe|paytm|neft|imps|bank|online|company|business|firm|done|made)$/

/** Which bank or app it was paid from: that says nothing of the thing bought ("computer for office hdfc" is a computer). */
const PAID_FROM = /^(sbi|hdfc|icici|axis|kotak|canara|iob|boi|pnb|bob|idbi|federal|kvb|tmb|cub|indusind|idfc|ubi|through|via|by|using|with|account|acct|current|savings|transfer|rtgs|cheque|googlepay|net|netbanking|banking)$/

const words = (s: string) => ` ${s.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim()} `
const stem = (w: string) => w.replace(/(es|s)$/, '')

export function purchasePurpose(text: string | null | undefined, paise: number, trade: string): Purpose {
  const kind = buying(text)?.kind
  if (kind && kind !== 'bought') return null
  const t = words(plainBuying(text))
  if (!BUY.test(t) || NOT_HERE.test(t)) return null
  if (/ (resale|resell|reselling|for sale|to sell|trading) /.test(t) || / raw materials? /.test(t)) return { goods: true }
  const left = t.trim().split(' ').filter((w) => !FILL.test(w) && !/^\d+$/.test(w))
  if (!left.length) return { unsaid: true }
  const use = FOR_USE.test(t), staff = FOR_STAFF.test(t)
  // What the client deals in is goods to it, unless the words say who or what it was bought for.
  const deals = words(trade).trim().split(' ').map(stem).filter((w) => w.length > 2)
  if (!use && !staff && left.some((w) => deals.includes(stem(w)))) return { goods: true }

  if ((staff && CARE.test(t)) || / refreshments? /.test(t)) return { ledger: { name: 'Staff Welfare', under: EXP, like: / uniform/.test(t) ? /^(staff welfare|(staff )?uniforms?( expenses?)?)$/ : /^staff welfare/ } }
  // Bought for the staff, and nothing said of what: their welfare.
  if (staff && !use && left.every((w) => new RegExp(`^${STAFF}$`).test(w))) return { ledger: { name: 'Staff Welfare', under: EXP, like: /^staff welfare/ } }
  const thing = keptThing(left.filter((w) => !PAID_FROM.test(w) && !/^(office|shop|factory|godown|use|own|purpose)$/.test(w) && !new RegExp(`^${STAFF}$`).test(w)).join(' '))
  if (thing) return paise >= SMALL_ASSET_PAISE ? { asset: thing } : { ledger: { name: 'Office Expenses', under: EXP, like: /^office expenses?$/ } }
  if (use || staff || PLAIN_COST.test(t)) {
    const rest = left.join(' ')
    const cost = costSaid(rest) ?? (() => { const s = saidHead(rest, 'out', null); return s && 'ledger' in s ? s.ledger : null })()
    if (cost && /expenses/i.test(cost.under)) return { ledger: cost }
    if (use) return { ledger: { name: 'Office Expenses', under: EXP, like: /^office expenses?$/ } }
  }
  // Said in words the usual reading does not know ("procured steel", "saaman vaanginom"): goods, as "purchased steel" is.
  return plainBuying(text) !== (text ?? '') ? { goods: true } : null
}

/** Goods used up in making things, or the cost of what was sold: it leaves the stock and is a cost now. No money moves. */
export function goodsUsed(text: string | null | undefined): Ledger | null {
  const t = words((text ?? '').replace(/(rs\.?|₹|inr)?\s*\d[\d,.]*/gi, ' '))
  if (/ (cost of (goods|sales)( sold)?|cogs) /.test(t)) return { name: 'Cost of Goods Sold', under: 'Direct Expenses', like: /^cost of (goods sold|sales)$/ }
  if (/ (materials?|stock|goods) (was |were )?(used|consumed|issued)( (up|in|for|to) .*)? $| (materials?|stock) consumption | consumption of (raw )?materials? /.test(t) && !/ (paid|bought|purchased?|sold) /.test(t)) return { name: 'Raw Materials Consumed', under: 'Direct Expenses', like: /^(raw )?materials? consumed$/ }
  return null
}
