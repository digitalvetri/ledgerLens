import type { AccountingIntent } from '@ledgerlens/core/caption-accounting'
import { inEnglish } from '@ledgerlens/core/tanglish'

/**
 * The account a short everyday message means, once the direction of the money is known ("interest" paid is a cost,
 * received it is income). Only when the WHOLE message is that wording (paid / for / bill / a month / an amount aside):
 * one more word that is not understood ("milk machine", "interest Ravi") leaves it to the usual reading. General
 * wordings of any trade; the client's own ledger of that kind is used when Books has exactly one.
 */
export interface SaidLedger { name: string; under: string; /** the client's own ledger of this kind */ like?: RegExp }
export type Said = { ledger: SaidLedger } | { meaning: AccountingIntent } | { nothing: true }

const EXP = 'Indirect Expenses', INC = 'Indirect Incomes', TAX = 'Duties & Taxes'
const PEOPLE = '(?:wife|husband|son|daughter|kids?|children|family|mother|father|mom|mum|dad|amma|appa|parents)'
const INVEST = 'Investments'
/** Money put away or taken back: never a cost or an income, whichever way it moves. */
const PUT_AWAY: [RegExp, SaidLedger][] = [
  [/^(?:fixed deposits?|fd|recurring deposits?|rd|term deposits?)(?: (?:account|renewal|renewed|opened|closed|matured|maturity|instal?lment|kattu))?$/, { name: 'Fixed Deposit', under: INVEST, like: /^(fixed|recurring|term) deposits?/ }],
  [/^(?:sip|mutual funds?|shares?|stock market|zerodha|groww|gold bond)(?: (?:sip|investment|instal?lment|redeemed|sold))?$/, { name: 'Investments', under: INVEST, like: /^(investments?|mutual funds?)$/ }],
  [/^(?:chit|chits|cheetu|chittu|seetu)(?: (?:fund|funds|panam|money|instal?lment|kattu|taken|eduthathu))?$/, { name: 'Chit Fund', under: INVEST, like: /^chit/ }],
  [/^post office(?: (?:savings?|deposit|rd))?$/, { name: 'Post Office Savings', under: INVEST, like: /^post office/ }],
  [/^credit card(?: (?:dues?|outstanding|instal?lment))?$/, { name: 'Credit Card', under: 'Current Liabilities', like: /^credit card/ }],
]
const DRAWINGS: SaidLedger = { name: 'Drawings', under: 'Capital Account', like: /drawings?/ }
const PURCHASES: SaidLedger = { name: 'Purchases', under: 'Purchase Accounts' }
const REPAIRS: SaidLedger = { name: 'Repairs & Maintenance', under: EXP, like: /^repairs?( (&|and) maintenance)?$/ }
const MACHINE = '(?:bike|two wheeler|scooty|scooter|car|van|auto|lorry|tempo|vehicle|vandi|ac|laptop|computer|system|printer|machine|machinery|generator|fridge|inverter|lift)'
const FAMILY = '(?:wife|husband|son|daughter|kids?|children|family|mother|father|mom|dad|amma|appa|parents|home|house|veedu|veetu)'

/** Words that add nothing to which account it is. */
const FILL = new Set(['paid', 'pay', 'payment', 'payments', 'sent', 'spent', 'given', 'gave', 'received', 'recd', 'got', 'for', 'the', 'a', 'an', 'to', 'from', 'of', 'towards', 'amount', 'amt', 'rs', 'rupees', 'inr', 'bill', 'bills', 'today', 'yesterday', 'this', 'last', 'month', 'monthly',
  'netbanking', 'la', 'anupinen', 'pannen', 'hdfc', 'sbi', 'icici', 'axis', 'kotak', 'canara', 'gpay', 'upi', 'phonepe', 'paytm', 'online', 'done', 'sir', 'new', 'some', 'we', 'i', 'have', 'has', 'been', 'is', 'was', 'kattinen', 'kattinom', 'kuduthen', 'kuduthom', 'pottathu', 'potten', 'pottom', 'vanginen', 'vanginom', 'vaanginen', 'vaanginom', 'vanginathu', 'vaanginathu', 'vangunen', 'vangunom',
  'jan', 'january', 'feb', 'february', 'mar', 'march', 'apr', 'april', 'may', 'jun', 'june', 'jul', 'july', 'aug', 'august', 'sep', 'sept', 'september', 'oct', 'october', 'nov', 'november', 'dec', 'december'])

const whole = (re: string) => new RegExp(`^(?:${re})$`)
const OUT: [RegExp, SaidLedger][] = [
  [new RegExp(`^(?:my )?(?:own|self) (?:use|purpose|expenses?)$|^(?:my )?house ?hold(?: expenses?)?$|^my ${FAMILY}(?: expenses?)?$|^(?:groceries|grocery|milk|vegetables|medicines?|things|items|maligai|saman) (?:my )?${FAMILY}$|^${FAMILY} (?:expenses?|groceries|grocery|selavu)$|^my (?:dress|clothes|watch|shoes|medicine|hospital|doctor|trip|birthday)$|^(?:my )?(?:dress(?:es)?|clothes|gift|toys?|books?|shoes|food|fees|money|pocket money|trip|hospital|doctor|medicines?|expenses?) (?:my )?${PEOPLE}$|^${PEOPLE}$|^(?:school|college) fees?(?: ${PEOPLE})?$`), DRAWINGS],
  [whole('gst(?: (?:tax|challan|return|liability|due))?'), { name: 'GST Payable', under: TAX }],
  [whole('tds(?: (?:tax|challan|return|due))?'), { name: 'TDS Payable', under: TAX }],
  [whole('(?:epf|pf)(?: (?:challan|contribution|due))?'), { name: 'PF Payable', under: TAX }],
  [whole('esi(?: (?:challan|contribution|due))?'), { name: 'ESI Payable', under: TAX }],
  [whole('(?:bank|sms|atm|neft|imps|rtgs)(?: service)? (?:charges?|fees?)'), { name: 'Bank Charges', under: EXP, like: /^bank charges?$/ }],
  [whole('interest|(?:kandhu )?vatti'), { name: 'Interest Paid', under: EXP, like: /^interest( paid| expenses?)?$/ }],
  [whole('commission|brokerage|broker(?:age)? (?:fees?|commission|charges?)'), { name: 'Commission Paid', under: EXP, like: /^(commission|brokerage)( paid| expenses?)?$/ }],
  [whole('(?:(?:mobile|phone|telephone|jio|airtel|vi|vodafone|idea|bsnl|sim|cell|number) ?)+(?:recharge|postpaid|prepaid|plan|pack|charges?)*(?: ?recharge)?|recharge'), { name: 'Telephone Charges', under: EXP, like: /^(telephone|phone|mobile)( (charges|expenses|bill|recharge))?$/ }],
  [whole('packing(?: (?:materials?|covers?|items?|things|box|boxes|tapes?))?|(?:carry|carrier|paper|plastic) (?:bags?|covers?)|covers?'), { name: 'Packing Material', under: EXP, like: /^packing( (materials?|charges|expenses))?$/ }],
  [whole('station[ae]r(?:y|ies)(?: items?| things)?|print ?outs?|printing(?: charges?)?|(?:visiting|business) cards?|(?:poster|flex|banner|notice|bill book|pamphlet)s?(?: printing)?|bill ?books?|xerox(?: copy| copies)?|photo ?cop(?:y|ies)'), { name: 'Printing & Stationery', under: EXP, like: /station[ae]ry/ }],
  [whole(`${MACHINE} (?:service|servicing|serviced|maintenance|repairs?|spares?|spare parts?|parts)|(?:tyre|tire|tube)s?(?: (?:change|changed|puncture))?|puncture|(?:car|bike|vehicle|van) wash`), REPAIRS],
  [whole('(?:(?:shop|office|house|godown) )?(?:light|bescom|kseb|tangedco|apspdcl|tsspdcl|current|power)(?: charges?)?'), { name: 'Electricity', under: EXP, like: /^electricity/ }],
  [whole('(?:parcel|dtdc|professional couriers?|st courier|blue ?dart|delhivery|speed ?post|courier)(?: charges?| service)?'), { name: 'Courier', under: EXP, like: /^(courier|postage)/ }],
  [whole('(?:porter|dunzo)(?: charges?)?'), { name: 'Transport Charges', under: EXP, like: /^transport/ }],
  [whole('(?:instagram|insta|facebook|fb|google|youtube|whatsapp|online|social media)(?: (?:ads?|promotions?|marketing|boost|boosting|advertisements?))+|ads|marketing'), { name: 'Advertisement', under: EXP, like: /^advertis/ }],
  [whole('(?:kovil |temple )?(?:nankodai|nangodai|nankodi)'), { name: 'Donation', under: EXP, like: /^donations?$/ }],
  [whole('milk|juices?|cool ?drinks?|tiffin|meals?|swiggy|zomato|(?:evening|morning)? ?snacks|parotta|biriyani|biryani|sapadu|saapadu|chai|bajji(?: bonda)?|bonda|vada|vadai|samosa|puffs|ice ?creams?|(?:birthday )?cakes?(?: staff)?'), { name: 'Staff Welfare', under: EXP, like: /^staff welfare/ }],
  [whole('hotel (?:stay|room|rent|booking)|lodge(?: rent)?|(?:flight|air|bus|train|taxi|cab|metro)(?: tickets?| fare)?|ola|uber|rapido|travels?|fast? ?tag(?: recharge)?'), { name: 'Travelling Expenses', under: EXP, like: /^travell?ing/ }],
  [whole('(?:ca|auditor|audit|accountant) (?:fees?|charges?)'), { name: 'Audit Fees', under: EXP, like: /^audit fees?$/ }],
  [whole('(?:lawyer|advocate|legal|vakil) (?:fees?|charges?)'), { name: 'Legal Charges', under: EXP, like: /^legal (charges|fees|expenses)$/ }],
  [whole('misc(?:ellaneous)?(?: expenses?)?|others?(?: expenses?)?|(?:shop|office|general|sundry|petty|small) (?:expenses?|selavu)|selavu'), { name: 'Miscellaneous Expenses', under: EXP, like: /^(misc(ellaneous)?|sundry|general) expenses?$/ }],
  [new RegExp('^(?:goods|raw materials?|materials?|stocks?|new stock|saman|saamaan|porul|sarakku)(?: (?:purchased?|bought|shop|business))?$|^\\S+(?: \\S+)? (?:resale|sale|selling|sell|sales)$'), PURCHASES],
]
const IN: [RegExp, SaidLedger][] = [
  [whole('interest|vatti'), { name: 'Interest Received', under: INC, like: /^interest (received|income|earned)$/ }],
  [whole('(?:sales |agent )?commission(?: agent)?|brokerage'), { name: 'Commission Received', under: INC, like: /^commission (received|income|earned)$/ }],
  [whole('(?:repair|repairs|service|servicing|job|maintenance|installation|delivery|labour)(?: work| job)? ?(?:income|charges?|fees?)?'), { name: 'Service Income', under: INC, like: /^service (income|charges? received|receipts?)$/ }],
  [whole('(?:(?:my|our|own|owners?|proprietor) ?)+(?:money|funds?|cash|kaasu|kasu|capital|investment)(?: (?:added|put in|invested))?|(?:partners? )?capital(?: partners?)?|(?:my |partners? )?investment(?: partners?)?|(?:gift )?(?:from )?(?:my )?'+PEOPLE+'(?: (?:shop|business|money))?'), { name: 'Capital A/c', under: 'Capital Account', like: /capital/ }],
  [whole('vithathu|vithom|vitrathu|vitradhu|viyabaram|vyabaram|business|counter|daily collection|collection'), { name: 'Sales', under: 'Sales Accounts' }],
]
const SETTLES = whole('(?:(?:old|previous|pending|remaining|full|part|final|all|credit|khata|kadan|paakki|baaki|first|1st|second|2nd|third|3rd|next) ?)+(?:balance|due|dues|settled|cleared|closed|settlement|instal?lments?)*|cleared|settlement|instal?lments?|(?:token|booking)(?: advance)?|(?:amazon|flipkart|meesho|swiggy|zomato|razorpay|myntra)(?: (?:settlement|payout))+|(?:balance|dues?) (?:cleared|settled|closed|over)|(?:customer|client|supplier|vendor|party)|(?:bill|balance|due)')
const SAYS_NOTHING = whole('shop|office|business|work|money|cash|kasu|kaasu|panam|vanthuchu|kasu vanthuchu|kaasu vanthuchu|wrong(?: transfer)?|by mistake|test')

function headOf(text: string | null | undefined, direction: 'in' | 'out', party: string | null | undefined): Said | null {
  const ws = (text ?? '').toLowerCase().replace(/ by (?:cash|gpay|upi|phonepe|paytm|neft|imps|rtgs|card|cheque|bank|[a-z]+ bank)(?= today| yesterday|$)/, '').replace(/&/g, ' and ').replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((w) => w && !/^\d+$/.test(w))
  if (!ws.length || ws.length > 8) return null
  const all = ws.filter((w) => !FILL.has(w))
  const s = (all.length > 1 ? all.filter((w) => w !== 'cash') : all).join(' ')
  if (!s) return null
  if (direction === 'out' && /^(?:from )?atm(?: cash)?(?: withdraw(?:al|n)?)?$/.test(s)) return { meaning: { kind: 'contra', sure: true, contra: { from: 'bank', to: 'cash' } } }
  const hit = PUT_AWAY.find(([re]) => re.test(s)) ?? (direction === 'out' ? OUT : IN).find(([re]) => re.test(s))
  if (hit) return { ledger: hit[1] }
  if (SETTLES.test(s) && party?.trim()) return { meaning: { kind: direction === 'in' ? 'receipt' : 'payment', sure: true, payFor: direction === 'in' ? 'customer' : 'supplier', needsParty: true } }
  return SAYS_NOTHING.test(s) ? { nothing: true } : null
}
/** The words as they were said, else as they read in English. */
export function saidHead(text: string | null | undefined, direction: 'in' | 'out', party: string | null | undefined): Said | null {
  const said = inEnglish(text ?? '')
  return headOf(text, direction, party) ?? (said === text ? null : headOf(said, direction, party))
}

const KEPT = 'laptops?|computers?|desktops?|monitors?|printers?|scanners?|projectors?|cctv(?: cameras?)?|cameras?|furniture|chairs?|tables?|desks?|cupboards?|sofas?|almirahs?|racks?|air conditioners?|ac|fridges?|refrigerators?|freezers?|generators?|inverters?|machines?|machinery|bikes?|scooters?|scooty|cars?|vans?|lorry|tempo|vehicles?|mobiles?|phones?|tv'
const BUYS = new Set(['purchase', 'purchased', 'bought', 'buy', 'buying', 'new', 'vanginathu', 'vaanginathu', 'vangiyathu'])
const KEPT_ONLY = new RegExp(`^(?:(?:office|shop|factory) )?(${KEPT})(?: (?:office|shop|factory))?$`)
/** Below this a thing bought to use is written off as a cost (the usual limit for charging small assets in full). */
export const SMALL_ASSET_PAISE = 5_000_00

const KEPT_THING = new RegExp(`^(?:(?:mobile|steel|wooden|plastic|dining|electric|digital|sewing|packing|weighing|xerox|billing) )?(?:${KEPT})(?: (?:and )?(?:${KEPT}))*$`)
const ANY_KEPT = new RegExp(`\\b(?:${KEPT})\\b`, 'i')
/** Is a thing kept for years named at all? */
export const namesKept = (words: string): boolean => ANY_KEPT.test(words)
/** These words name only a thing that is kept for years ("office chairs and tables"); null for anything more. */
export const keptThing = (words: string): string | null => (KEPT_THING.test(words) ? words : null)

/** The thing a whole message says was bought to keep ("laptop purchase", "bought new printer"); null for anything more. */
export function boughtToKeep(text: string | null | undefined, paise: number): string | null {
  if (paise < SMALL_ASSET_PAISE) return null
  const ws = (text ?? '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((w) => w && !/^\d+$/.test(w))
  if (ws.length > 8 || !ws.some((w) => BUYS.has(w))) return null
  return KEPT_ONLY.exec(ws.filter((w) => !FILL.has(w) && !BUYS.has(w)).join(' '))?.[1] ?? null
}
