/**
 * What a message says of a sale. Work done for a customer is a sale of services, not money paid for a service; goods a
 * customer sent back undo a sale; a discount given afterwards lowers what is owed; and an order or a quotation is no sale
 * at all until something is delivered. Null: the message is not one of these and is read as usual.
 */
import { buying } from './buyWords'

const SERVICE = '(?:services?|consult(?:ing|ation|ancy)|(?:web ?site|software|app|application) (?:development|design|maintenance|work|support)|development|designing|installation|amc|repair(?:ing)?|training|project|job ?work|service charges?)'
const HAS_SERVICE = new RegExp(` ${SERVICE} `)
/** Said of work for someone else. "done" alone may be the client's own bike being serviced. */
const FOR_THEM = / (provided|completed|delivered|rendered|finished|billed|invoiced|issued|raised|services? given|invoice (sent|given)) /
const GOT_PAID = / (received|recd|got|credited|collected|cash|upi|gpay|phonepe|paytm|neft|imps|cheque|advance|paid) /
const OWN_PLACE = /^(the |our |my )?(office|shop|factory|godown|house|home|car|bike|van|lorry|vehicle|machine|computer|laptop|ac|generator|printer|building|staff|business|company)\b/
const NOT_NAME = new Set(('customer customers client clients party buyer them him her goods material materials items service services work the a an our my for to from by of and in on at with invoice bill amount amt rs rupees inr only today yesterday new completed next future not but yet delivered '
  + 'which is was this that worth total').split(' '))
const GOODS = '(?:goods|materials?|items?|products?|stock|things)'

export const plainWords = (s: string | null | undefined) => ` ${(s ?? '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim()} `
const title = (s: string) => s.split(' ').map((w) => w[0]!.toUpperCase() + w.slice(1)).join(' ')
function nameIn(s: string | undefined): string | null {
  const ws = (s ?? '').trim().split(' ')
  const out: string[] = []
  for (const w of ws) { if (!w || /\d/.test(w) || NOT_NAME.has(w)) { if (out.length) break; continue } out.push(w) }
  return out.length && out.length <= 5 ? title(out.join(' ')) : null
}

export type SaleMeaning = { kind: 'order' | 'quotation' } | { kind: 'service' | 'return' | 'discount'; party: string | null } | null

/** `known`: is this the name of a customer already in Books? */
export function saleMeaning(text: string | null | undefined, known: (name: string) => boolean = () => false): SaleMeaning {
  const t = plainWords(text)
  const paid = GOT_PAID.test(t.replace(/ (received|recd|got) (?=(an? |the |new |purchase |sales? |work )*(orders?|quotations?|quotes?|enquir|inquir|estimate))/g, ' ').replace(/ (orders?|quotations?|quotes?|enquir\w*|inquir\w*|estimates?|request) (received|recd|got) /g, ' $1 '))
  if (!paid && !/ (sold|sales? (?!order)|bill|invoice (?!proforma)|purchased|bought|against) /.test(t)) {
    if (/ (quotations?|quotes?|enquir(y|ies)|inquir(y|ies)|estimates?|proforma) /.test(t) && !/ (charges?|fees?) /.test(t)) return { kind: 'quotation' }
    if (/ ((received|recd|got|new|placed|confirmed) (an? |the |new |purchase |sales? |work )*orders?|orders? (received|recd|confirmed|placed|from|not)|(purchase|sales?|work) orders?) /.test(t) && !/(?<!not )(?<!not yet )(?<!yet to be ) (delivered|completed|supplied) /.test(t.replace(/ (not( yet)?|yet to be) (delivered|completed|supplied) /g, ' '))) return { kind: 'order' }
  }
  if (paid) return null
  const back = new RegExp(` ${GOODS} (?:was |were )?returned (?:by|from) (.+)$`).exec(t) ?? new RegExp(`^ (.+?) (?:has |have )?returned (?:the |some |our )?${GOODS} `).exec(t)
  if (back && !/^(we|i|goods|materials?|purchased?|damaged)\b/.test(back[1]!.trim()) && !new RegExp(` returned (the |some |our )?${GOODS} to `).test(t)) return { kind: 'return', party: nameIn(back[1]) }
  if (/ discount /.test(t) && / (gave|given|allowed|give) /.test(t)) return { kind: 'discount', party: nameIn(/ (?:to|for) (.+)$/.exec(t)?.[1]) }
  if (HAS_SERVICE.test(t) && !/ (by|from|bought|purchased?|sent|spent|gave) /.test(t)) {
    const to = / (?:to|for) (?!(?:the |a )?(?:completed|service|services|work|website|software|installation)\b)([^\d]+)/.exec(t)?.[1]?.trim()
    if (to && OWN_PLACE.test(to) && !/ (customer|client) /.test(t)) return null
    const who = nameIn(to)
    if (FOR_THEM.test(t) ? !!to : / done for /.test(t) && (/ (customer|client) /.test(t) || (!!who && known(who)))) return { kind: 'service', party: who }
  }
  return null
}

const NOT_NEW = / (advances?|adv|against|balance|dues?|pending|previous|old|settle(d|ment)?|invoices?|bills?|returns?|returned|refund(ed)?|loans?|deposits?|orders?|commission|incentive|tax|gst|scrap|waste|discount|bought|purchased?) /
/** Money received for a sale made there and then: of goods, or of a service. */
export function soldNow(text: string | null | undefined): 'goods' | 'service' | null {
  if (buying(text)?.kind === 'sold') return 'goods'
  const t = plainWords(text)
  if (NOT_NEW.test(t)) return null
  if (HAS_SERVICE.test(t)) return 'service'
  return / (sold|sales?) /.test(t) ? 'goods' : null
}

/** The number in the words counts things ("10 chairs"), so it is not a second amount. `amount`: the entry's own, in rupees. */
export function onlyQuantities(text: string | null | undefined, amount: number): boolean {
  const s = (text ?? '').toLowerCase().replace(/(\d),(?=\d)/g, '$1')
  const others = [...s.matchAll(/(rs\.?|₹|inr|@)?\s*(?<![\w.])(\d+(?:\.\d+)?)(?![\d.]*\d)\s*([a-z]*)/g)].filter((m) => Number(m[2]) !== amount)
  return others.length > 0 && others.every((m) => !m[1] && Number(m[2]) < 1000 && /^([a-z]{2,}s|kg|kgs|pcs|pc|nos|no|box|bag|dozen|ltr|litre|ton|mtr|meter|set|piece|unit|roll|pair|sqft)$/.test(m[3]!) && !/^(rs|rupees|lakhs?|thousands?)$/.test(m[3]!))
}
