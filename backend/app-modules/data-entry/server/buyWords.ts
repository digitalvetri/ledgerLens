/**
 * The many ways of saying "purchased": buy, buying, procured, acquired, a slip of spelling, Tamil in its own letters or in
 * English ones. They are turned into the one word the purchase rules read; the voucher keeps the client's own words.
 * And who bought: "customer bought from us" is a sale, "planning to buy" is nothing yet, "already purchased" is a debt paid.
 */
import { inEnglish } from '@ledgerlens/core/tanglish'

const TA = '[\\u0B80-\\u0BFF]'
/** Tamil "vaangi-" is also said of money taken: a loan, an advance, a salary. That is no purchase. */
const TAKEN = /(^|\s)(panam|kaasu|kasu|cash|money|kadan|loan|advance|salary|sambalam|vatti|interest)(\s|$)|பணம்|பணத்த|காசு|கடன்|லோன்|அட்வான்ஸ்|சம்பளம்|வட்டி/i

const NOUNS: [RegExp, string][] = [
  [new RegExp(`மூலப்?\\s*பொரு${TA}*`, 'g'), ' raw materials '], [new RegExp(`(பொருட்க|பொருள்|சாமான்|சரக்கு|சரக்க)${TA}*`, 'g'), ' goods '],
  [new RegExp(`விற்பனைக்${TA}*`, 'g'), ' for resale '], [new RegExp(`(ஊழியர்|பணியாளர்|தொழிலாளர்|ஸ்டாஃப்|ஸ்டாப்)${TA}*`, 'g'), ' for staff '], [new RegExp(`(அலுவலக|ஆபீஸ்|ஆஃபீஸ்|ஆபிஸ்)${TA}*`, 'g'), ' for office '], [new RegExp(`(கடைக்கு|கடை)${TA}*`, 'g'), ' for shop '],
  [new RegExp(`(லேப்டாப்|மடிக்கணினி)${TA}*`, 'g'), ' laptop '], [new RegExp(`(கம்ப்யூட்டர்|கணினி)${TA}*`, 'g'), ' computer '], [new RegExp(`(ஃபர்னிச்சர்|பர்னிச்சர்|மரச்சாமான்)${TA}*`, 'g'), ' furniture '], [new RegExp(`நாற்காலி${TA}*`, 'g'), ' chairs '], [new RegExp(`(மேசை|மேஜை)${TA}*`, 'g'), ' tables '], [new RegExp(`(இயந்திர|மெஷின்)${TA}*`, 'g'), ' machine '],
  [new RegExp(`(ஸ்டேஷனரி|எழுதுபொரு)${TA}*`, 'g'), ' stationery '], [/(டீ|தேநீர்|சாயா)(?![\u0B80-\u0BFF])/g, ' tea '], [/(காபி|காஃபி)(?![\u0B80-\u0BFF])/g, ' coffee '], [new RegExp(`(ஸ்நாக்ஸ்|தின்பண்ட)${TA}*`, 'g'), ' snacks '], [new RegExp(`(சாப்பாடு|உணவு)${TA}*`, 'g'), ' food '], [new RegExp(`(சீருடை|யூனிஃபார்ம்)${TA}*`, 'g'), ' uniforms '],
  [/\bm(oo|u)la ?porul(gal|kal)?\b/gi, 'raw materials'], [/\b(porul|porul(gal|kal)|porutkal|sa+ma+n(gal)?|sarakku)\b/gi, 'goods'],
  [/\b(staff|office|shop|company|workers?|employees?) ?-?(u?kk?u|kaga|kaaga)\b/gi, 'for $1'], [/\bkadai ?(ku|kku)\b/gi, 'for shop'],
]
const PLAN_TA = new RegExp(`வாங்க(ணும்|னும்|வேண்டும்|\\s*(வேண்டும்|போகிறோம்|போறோம்|போறேன்|பிளான்))`)
const PLAN = / (planning|plan|plans|planned|want|wants|wanted|need|needs|going|wish|like|intend|intending|thinking|about|have|has|yet|quotation|quote|enquiry|decided) (to|of|for) (\w+ ){0,3}(buy|buying|purchase|purchasing)| (will|shall|may|should|must) (buy|purchase) | to be (bought|purchased) | v+a+n+g+a+(num|nom|porom|poren|ndum)? | (goods|materials?|items?|\w+) to (buy|purchase) /

/** How many letters apart two words are, up to 3. */
function apart(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 3
  let row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1))
    row = next
  }
  return row[b.length]!
}
const REAL = new Set(['brought', 'sought', 'fought', 'thought', 'ought', 'taught', 'caught', 'nought', 'purchaser', 'purchasers', 'purpose', 'purposes', 'chased', 'merchant'])
function isBuying(w: string): boolean {
  if (/^(buy|buys|buying|bought|purchase|purchases|purchased|purchasing|procure|procured|procuring|acquire|acquired|acquiring)$/.test(w) || /^v+a+n+g+(i|y)[a-z]{2,}$/.test(w)) return true
  if (REAL.has(w) || !/^(p|b)/.test(w)) return false
  return w.length >= 7 && w[0] === 'p' ? apart(w, 'purchased') <= 2 || apart(w, 'purchase') <= 1 || apart(w, 'purchasing') <= 2 : w.length >= 5 && w[0] === 'b' && apart(w, 'bought') === 1
}

/** The words with every way of saying "bought" as "purchased", and the everyday Tamil names of things in English. */
export function plainBuying(text: string | null | undefined): string {
  const plain = inEnglish(text ?? '')
  // "staff ku tea vaanginom" reads as a cost paid for, but the message does say it was bought.
  const s = plain.startsWith('paid for ') && (text ?? '').split(/[^A-Za-z]+/).some((w) => isBuying(w.toLowerCase())) ? (text ?? '') : plain
  if (!s.trim() || (TAKEN.test(s) && (s === text || !/^purchased /.test(s)))) return text ?? ''
  const ta = s.replace(new RegExp(`வாங்கி${TA}+`, 'g'), ' purchased ')
  let bought = ta !== s
  const words = ta.replace(/[A-Za-z]+/g, (w) => { if (!isBuying(w.toLowerCase())) return w; bought = true; return /^(purchased?|purchases|bought)$/i.test(w) ? w : 'purchased' })
  if (!bought) return text ?? ''
  return NOUNS.reduce((t, [re, to]) => t.replace(re, to), words).replace(/\s+/g, ' ').trim()
}

const flat = (s: string) => ` ${s.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim()} `
const title = (s: string) => s.split(' ').map((w) => w[0]!.toUpperCase() + w.slice(1)).join(' ')
export type Buying = { kind: 'bought' | 'plan' | 'settles' } | { kind: 'sold' | 'returned'; party: string | null } | null

export function buying(text: string | null | undefined): Buying {
  const raw = text ?? ''
  if (PLAN_TA.test(raw)) return { kind: 'plan' }
  const was = flat(raw), t = flat(plainBuying(raw))
  const back = / returned (?:the |some |damaged )?(?:goods|materials?|items?|stock|products?) to (.+?) (?:\d|$)/.exec(was)
  if (back) return { kind: 'returned', party: /^(the |our |my )?(suppliers?|vendors?|shop|seller)$/.test(back[1]!) ? null : title(back[1]!) }
  if (PLAN.test(was) && !/ (paid|bought|purchased|sent) /.test(was) && !/^purchased /.test(inEnglish(raw))) return { kind: 'plan' }
  if (!/ (purchased?|purchases|bought) /.test(t)) return null
  const them = /^ (.+?) (?:has |have )?(?:purchased|bought) .*(?:from us|from our (?:shop|company|store|business)|from me) /.exec(t)
  if (them && !/^(we|i|company|our company|goods|materials?|items?)$/.test(them[1]!)) return { kind: 'sold', party: /^(a |the |our |one )?(customers?|clients?|buyers?|party)$/.test(them[1]!) ? null : title(them[1]!.replace(/^(customer|client) /, '')) }
  if (/^ (a |the |our |one )?(customers?|clients?) (has |have )?(purchased|bought) /.test(t)) return { kind: 'sold', party: null }
  if (/ (paid|payment|pay|sent|settled) /.test(t) && / (already|earlier|previously|before) (purchased|bought) | (purchased|bought) (\w+ )?(already|earlier|previously|before|last (week|month)) /.test(t)) return { kind: 'settles' }
  return { kind: 'bought' }
}
