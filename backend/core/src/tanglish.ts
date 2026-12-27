/**
 * Tamil in English letters, put into the plain English the message readers know: "Ananth Traders kitta porul vanginen
 * 200 cash" → "purchased goods 200 from ananth traders by cash". Tamil says who first and the verb last, so the
 * sentence is put together again, not only its words swapped. Only a message with one of the verbs below is touched;
 * what cannot be told (money taken or goods bought?) is left as it was, and waits for a person. Pure, rules only.
 */
import { isOnlyCost } from './cost-phrases';
import { EXPENSE_HEAD_WORDS } from './expense-heads';

const BANKS = new Set(['sbi', 'hdfc', 'icici', 'axis', 'kotak', 'canara', 'iob', 'boi', 'pnb', 'bob', 'idbi', 'federal', 'kvb', 'tmb', 'cub', 'indusind', 'idfc', 'ubi', 'baroda']);
const MODES = new Set(['cash', 'gpay', 'phonepe', 'paytm', 'upi', 'bhim', 'neft', 'rtgs', 'imps', 'cheque', 'chq', 'check', 'card', 'bank', 'account', 'online', 'netbanking', ...BANKS]);
const DAYS = new Set(['today', 'innaiku', 'inniki', 'inniku', 'innaikku', 'innikku', 'indru', 'yesterday', 'yday', 'ninnaiku', 'nethu', 'nethiku', 'nethiki', 'nethikku', 'neththu', 'netru']);
const GOODS = /^(goods|materials?|stocks?|items?|products?|porul|porul?u?(gal|kal)|porutkal|sa+ma+n(gal|galai)?|arisi|rice|sugar|sakkarai|vegetables?|kaikari|kaaikari|fruits?|pazham|maligai|groceries|muttai|egg|eggs|onion|vengayam|cloth|thuni|sarees?|pudavai|cement|plywood|thengai|maavu|paruppu|sar[au]+k+u|char[au]+k+u|ma+l)$/;
const MONEY = new Set(['paisa', 'panam', 'pana', 'panatha', 'panathai', 'kaasu', 'kasu', 'rokkam', 'money', 'amount', 'amt', 'payment', 'thogai', 'pathi']);
const TO = new Set(['ku', 'kku', 'ukku', 'ikku', 'ki', 'kaga', 'kaaga']);
const FROM = new Set(['kitta', 'kitte', 'kittae', 'kita', 'kite', 'kittendhu', 'kitendhu', 'kittaye', 'idam', 'idamirundhu', 'kittarundhu', 'kittarndhu', 'kitturundhu']);
const TAIL = /^(lendhu|lerndhu|lirundhu|larundhu|irundhu|irnthu|irndhu|irundhu|irunthu|irundu|irindhu|irunthe|irundhe|rundhu|erundhu)$/;
/** Words that carry no meaning once the sentence is put together. */
const NOISE = new Set(['thiruppi', 'thirupi', 'thirumba', 'aachu', 'achu', 'aana', 'ana', 'aagi', 'ah', 'aa', 'la', 'le', 'um', 'dha', 'dhan', 'than', 'thaan', 'da', 'pa', 'nga', 'ga', 'sir', 'anna', 'bro', 'ji', 'mam', 'madam', 'akka', 'ippo', 'ipo', 'ippothan', 'ipothan', 'inga', 'anga', 'oru', 'konjam', 'mothama', 'motham', 'total', 'naan', 'nan', 'naanga', 'nanga', 'namma', 'nama', 'en', 'enga', 'oda', 'and', 'innum', 'inum', 'ini', 'mattum', 'apram', 'apuram', 'aprom', 'appuram', 'apparam', 'piragu', 'pinnadi', 'vandhen', 'vandhom', 'vanthen', 'vanthom', 'poi', 'poyi', 'vangittu', 'vaangittu', 'eduthu', 'adutha', 'varam', 'vaaram', 'masam', 'maasam', 'ellam', 'ellaam', 'avar', 'avanga', 'moolama', 'mulama', 'vazhiya', 'vazhi', 'through', 'via', 'by', 'used', 'use', 'panni', 'ku', 'kku', 'ukku', 'worth', 'ruba', 'rooba', 'roobai', 'rubai']);
const SELF = new Set(['enaku', 'enakku', 'namaku', 'namakku', 'engaluku', 'engalukku', 'engalukku', 'enkitta', 'engakitta', 'nammakitta', 'me', 'us']);
const OWN_PLACE = new Set(['kadai', 'kada', 'shop', 'office', 'godown', 'company', 'factory', 'business', 'stock']);
/** Never the start of a person's or a firm's name. */
const NOT_NAME = new Set(['advance', 'balance', 'bal', 'baaki', 'bakki', 'bill', 'bills', 'invoice', 'full', 'part', 'final', 'pending', 'previous', 'old', 'pazhaya', 'palaya', 'credit', 'debit', 'loan', 'kadan', 'udhar', 'sales', 'sale', 'purchase', 'owner', 'partner', 'proprietor', 'boss', 'i', 'we', 'he', 'she', 'they', 'who', 'yaar', 'not', 'no', 'already', 'mun', 'munpanam', 'for', 'to', 'from', 'the', 'a', 'my', 'our', 'transfer', 'deposit', 'order', 'extra', 'another', 'return', 'refund', 'daily', 'counter', 'today', 'total', 'company', 'office', 'shop', 'kadai', 'god', 'please', 'pls', 'then', 'also', 'customer', 'supplier', 'staff', 'driver', 'someone', 'nobody', 'anyone', 'never', 'yet', 'just', 'only']);

/** "vanginen", "vaangitom", "vangirukom"…: every past form; "vangi" (having bought) and "vangunga" (please buy) are not. */
const BUY = /^va+n+g(?!i$|iko|unga|ungal|uven|uvom|ura|urom|uren)[iuy][a-z]+$/;
const SELL = /^vi+(?:t+h+|t+r)(?:u?t+|u|i)?(?:en|om|ohm|ein|achu|a+chu|athu|adhu|a|[iu]?ruk+[eo]?[nm]?u?|uk+om|uk+en)$/;
const SALES_NOUN = /^(varuma+nam|vi+yaa?ba+ram|vi+yaa?pa+ram|vya+[bp]a+ram|virpanai|vir?panai|collection)$/;
const GOT = /^va+n(?:dh|th|d|t)h?(?:[ua]?(?:d[iu]?)?(?:ch?chu|chu|chi|dhu|thu|thathu|dhadhu|dhathu)|uru(?:ch?chu|chu|ku|kku)|iruku|irukku|irichu|irchu|utu?chu|udhu)$|^kida[iy]?(?:ch|tch|th)[a-z]{2,}$|^va+s[ou]+l(?:achu|aachu|anathu)?$/;
/** Someone else gave / sent / paid ("Suresh kuduthar", "Kumar anupitanga"). */
const THEY = /^(?:[kg][uo]du(?:th|tth|thth)(?:ut+|it+)?|anup+(?:in|it+|ut+)|kat+(?:in|it+)|po(?:t+|t+ut+)|tha(?:ndh|nth|nd|nt)h?(?:ut+)?|pan+(?:in|it+|ut+)?|sen[dt]pan+(?:in)?)(?:a+r|a+ru|a+nga|a+ngal|a+n|a+rgal|uruk+a+r|uruk+a+nga|iruk+a+r|iruk+a+ru|iruk+a+nga|iruk+a|iruka+r|irukka+r|iruka+nga|irukka+nga)$/;
/** We / I did it. */
const DID = /^(?:pan+(?:in|it+|ut+)?|pan+iya?|sen(?:j|ch|c)?|seidh|seyth)(?:en|om|ein|achu|a+chu|iyachu|irukken|iruken|irukom|irukkom)$/;
const TOOK = /^edu(?:th|tth|thth)(?:en|om|ein|achu|ut+en|ut+om|uk?kit+en|ukiten|ukitten|ukkitom)$/;
const PUT = /^po(?:t+|tt+ut+|t+ut+)(?:en|om|ein|a+n|a+r|a+chu|a+nga|iruken|irukken|irukom)$/;
const NOT = /^(?:[kg][uo]du(?:k+a|kka)|anup+a|kat+a|tha+ra|va+ra?|ku?dai?k+a|kidaik+a|pan+a|va+nga|vik+a|po+da|pay ?pan+a)(?:la+|lai|le|villai|vilai|vilae|la+da)$|^(?:a+gala|a+gale|a+kala|varla|tharla|kudukkala|pannala|illa|illai|ille|illae|mudiyala|mudiyalai|mudiyale|mudiyathu|mudiyadhu|fail|failed|failure|mudila|theriyala|therila|theriyalai|theriyale)$/;
const LATER = /^(?:[kg][uo]du(?:k+a|kka)|anup+a|kat+a|tha+ra|va+ra|va+nga|vik+a|po+da|pan+a|edu(?:k+a))(?:num|nom|nnum|num?ga|porom|poren|po+rom|po+ren|numam|vendum|vendiyadhu|vendiyathu|vendi)$|^(?:[kg][uo]dup+|anup+uv|kat+uv|tharuv|tha+r|varuv|pannuv|pan+uv|va+nguv|vip+|poduv|edup+)(?:en|om|a+r|a+nga|a+n|ein|anga)$|^(?:[kg][uo]du(?:k+[iae]r|kr)|tha+r|anup+[iu]r|kat+[iu]r|pan+[iu]r)(?:en|om|a+r|a+nga|a+ru)$|^(?:pothum|podhum|vendum|venum|venam|vendam|varum|tharum|vara?porudhu|vendiyadhu|vendiyathu|vendi)$/;
const ASK = /^(?:[kg][uo]du(?:nga|ngal)?|kudungalen|anup+(?:u|unga|ungal)|kat+unga|po+dunga|pan+unga|[a-z]{3,}(?:dunga|dungal)|va+ngunga|tha+nga|tharunga|sollunga)$|^(?:vandh|vanth|kuduth|koduth|anupi|anup+i|pot+|kat+i|panni|pann)u?(?:ch|cht)?a+cha+$|^(?:vandhucha|vanthucha|vandhacha|vanthacha|kuduthacha|kuduthachaa|anupiyacha|anupicha|kattiyacha|pottacha|kuduthingala|kuduthengala|anupineengala|anupiningala|kuduthutingala|vandhudha|vanthutha)$/;
const HOME = /^(?:ve+d+u|ve+t+u|vi+t+u|vi+d+u|ve+t+[iu]k+u|kudumbam|kudumba|personal|sondha|sontha|sondham|sontham)$/;

/**
 * A Tamil verb is its root and an ending, and each is spelt many ways. Read on a plain spelling (doubled letters once,
 * th / dh as t / d), the root says what was done and the ending who did it and whether it has happened. The word is
 * then written the one way the rules below know.
 */
const simple = (w: string) => w.replace(/(.)\1+/g, '$1').replace(/th/g, 't').replace(/dh/g, 'd').replace(/ae/g, 'e').replace(/oa/g, 'o').replace(/iy/g, 'i').replace(/(.)\1+/g, '$1');
type Form = 'did' | 'they' | 'later' | 'not' | 'ask';
/** [what the word begins with once it has happened, …while it has not, the one spelling of each form] */
const ROOTS: [string, string, Record<Form, string>][] = [
  ['[kg][uo]d[ui]?t', '[kg][uo]d[ui]?', { did: 'kuduthen', they: 'kuduthar', later: 'kudukanum', not: 'kudukala', ask: 'kudunga' }],
  ['t[ae]nd|t[ae]nt', 'tar?', { did: 'kuduthen', they: 'kuduthar', later: 'tharanum', not: 'tharala', ask: 'kudunga' }],
  ['an[uo]?p', 'an[uo]?p', { did: 'anupinen', they: 'anupinar', later: 'anupanum', not: 'anupala', ask: 'anupunga' }],
  ['kat', 'kat', { did: 'kattinen', they: 'kattinar', later: 'kattanum', not: 'kattala', ask: 'kattunga' }],
  ['pot', 'po[dt]?', { did: 'potten', they: 'pottar', later: 'podanum', not: 'podala', ask: 'podunga' }],
  ['pan|sen[jc]h?|seid|seit', 'pan|sei', { did: 'pannen', they: 'pannar', later: 'pannanum', not: 'pannala', ask: 'pannunga' }],
  ['ed[uo]?t', 'ed[uo]?', { did: 'eduthen', they: 'eduthar', later: 'edukanum', not: 'edukala', ask: 'edunga' }],
  ['vang', 'vang', { did: 'vanginen', they: 'vanginar', later: 'vanganum', not: 'vangala', ask: 'vangunga' }],
  ['va+n[td](?!ana|an$|ha)|k[ie]d[ae]i?[ct]', 'var', { did: 'vandhuchu', they: 'vandhuchu', later: 'varanum', not: 'varala', ask: 'vandhucha' }],
  ['vit(?!al|ya|u?n$)', 'vi[kt]', { did: 'vithen', they: 'vithar', later: 'vikkanum', not: 'vikkala', ask: 'vikkunga' }],
];
const MIDDLE = '(?:aruk|[iu]?(?:t|n|r|k|d|y|c?ch))*[iu]?';
const FORMS = ROOTS.map(([done, open, say]) => ({
  say,
  ask: new RegExp(`^(?:${done}|${open})${MIDDLE}(?:unga|ungal|ungalen|ingala|engala|angala|ingla|a?cha|[a-z]*(?:lai?y?a|leya|lenga|n[ua]ma|lama|ena|oma|[td]ana|[td]arla?))$`),
  not: new RegExp(`^(?:${open})[iu]?(?:k|r|v)*(?:a?la|a?lai|a?le|avil+ai|avila|a?mat(?:en|om|ar|anga|an))$`),
  later: new RegExp(`^(?:${open})[iu]?(?:k|p|v|r|b)*(?:[ae](?:num|nom|numam|nu)|a+lam|[aieu]?(?:pen|pom|par|panga|ven|vom|var|varu|vanga|ren|rom|raru|rar|ranga|poren|porom|porar|poranga))$`),
  they: new RegExp(`^(?:${done})${MIDDLE}(?:ar|aru|aru|anga|angal|an|a?rgal)$`),
  did: new RegExp(`^(?:${done})${MIDDLE}(?:en|ein|in|om|on|achu|adu|atu|uchu)$`),
}));
/** Said for something, not that it was done: "vangina panam", "anupina selavu". */
const HAVING = /(?:na|ta|tha|cha)$/;
/** "pottu vidunga", "kuduthuttu ponar", "anupi vitten": the second word carries the ending. */
const JOINED = /(?<![a-z])([kg][uo]du(?:t+h+)?u?t*u|anup+i(?:t+u)?|kat+i(?:t+u)?|po(?:t+u|t+ut+u)|pan+i(?:t+u)?|edu(?:t+h+)?u?t*u|va+ngi(?:t+u)?|vithu(?:t+u)?) (v[ia]+[td][a-z]*|vach[a-z]*|pon[a-z]*|po+na+r[a-z]*|poi[a-z]*|vandh?[a-z]*|vanth[a-z]*|kit+[a-z]*|iruk+(?:om|en|en|ohm)|mudi[a-z]*|a+ch(?:u|chu))(?![a-z])/g;

function verbForm(w: string): string | null {
  if (w.length < 5 || EXPENSE_HEAD_WORDS[w] || MODES.has(w) || DAYS.has(w) || FROM.has(w)) return null;
  if (/^(kath|poth|pandi|pandy|kadh)/.test(w)) return null; // Kathar, Pandian: people
  const v = simple(w);
  for (const f of FORMS) for (const k of ['ask', 'not', 'later', 'they', 'did'] as const) if (f[k].test(v)) return f.say[k];
  return null;
}
/** The message with its verbs in one spelling; `lost`: it has a verb of giving or taking that could not be placed. */
function plainVerbs(text: string): { text: string; lost: boolean } {
  let lost = false;
  const joined = text.replace(JOINED, (m, a: string, b: string) => {
    const root = ROOTS.find(([done, open]) => new RegExp(`^(?:${done}|${open})`).test(simple(a)));
    const x = simple(b).replace(/^a?chu$|^achu$/, 'achu'), k: Form | null = /(unga|ungal)$/.test(x) ? 'ask' : /(num|ren|rom|ven|vom)$/.test(x) ? 'later' : /(ar|aru|anga|an)$/.test(x) ? 'they' : /(en|om|achu|adu|atu)$/.test(x) ? 'did' : null;
    return root && k ? root[2][k] : m;
  });
  const out = joined.replace(/[a-z]+/g, (w) => {
    if (/^adi?ch+(en|om|achu|aachu)$/.test(w)) return 'potten'; // petrol "adichen": filled
    const v = verbForm(w);
    if (!v && w.length >= 7 && /^([kg][uo]dut|anup[iu]|vang[iu]|edut)/.test(simple(w)) && !HAVING.test(w) && !BUY.test(w) && !TOOK.test(w) && !THEY.test(w) && !/uk+u$/.test(w)) lost = true;
    return v ?? w;
  });
  return { text: out, lost };
}

/** "Ravikitta", "Muruganukku", "Raviku" → the name and its ending. */
function split(w: string): string[] {
  if (HOME.test(w)) return [w];
  if (/^kadan(u?k+u|uk+aga|la|a+|a+ga)$/.test(w)) return ['kadan', 'ku'];
  let m = /^([a-z]{3,}?)(kitt?a|kitt?e)(irundhu|irunthu|rundhu)?$/.exec(w);
  if (m) return [m[1]!, 'kitta'];
  if (DAYS.has(w) || SELF.has(w) || LATER.test(w) || TO.has(w) || /^(naalaiku|nalaiku|naalaikku|nalaikku|ethuku|edhuku|ethukku|edhukku|athuku|adhuku|athukku|adhukku|vandhiruku|sarakku|saraku|saruku|sarukku|charakku|irukku|iruku|vandhuruku|kanaku|kanakku|thanku|thukku|paaku|paakku|vilaku|vilakku|muruku|murukku)$/.test(w)) return [w];
  m = /^([a-z]{3,}?)(ukku|ikku|kku)$/.exec(w) ?? (w.length >= 5 ? /^([a-z]{3,})(ku)$/.exec(w) : null);
  if (m && !GOT.test(w) && !NOT.test(w)) return [m[1]!.replace(/(.)v$/, '$1'), 'ku'];
  // "Sakthi Storesla", "bankla", "hdfcla"
  m = /^([a-z]{3,})(la|lendhu|lerndhu|lirundhu|larundhu)$/.exec(w);
  if (m && (MODES.has(m[1]!) || /^(stores?|traders|shop|kadai|market|atm|agenc(y|ies))$/.test(m[1]!))) return m[2] === 'la' ? [m[1]!, 'la'] : [m[1]!, 'la', 'irundhu'];
  return [w];
}

const isNum = (w: string) => /\d/.test(w);
const isUnit = (w: string) => /^(rs\.?|rupees?|inr|k|lakhs?|lacs?|l|kgs?|kilo|nos?|pcs?|pieces?|bags?|boxes?|box|litres?|ltrs?|units?|dozens?|loads?|mootai|moota|mutta)$/.test(w);
const FIX: Record<string, string> = { net: 'internet', vadaga: 'rent', vaadaga: 'rent', vadagaiku: 'rent', karant: 'electricity', karent: 'electricity', kerant: 'electricity', baaki: 'balance', bakki: 'balance', baki: 'balance', pazhaya: 'previous', palaya: 'previous', pazhaiya: 'previous', kilo: 'kg', vatti: 'interest', vadagai: 'rent', vaadagai: 'rent', vadakai: 'rent', sambalam: 'salary', samblam: 'salary', munpanam: 'advance', selavu: 'expenses', selavuku: 'expenses', sapadu: 'food', saapadu: 'food', sappadu: 'food', saappadu: 'food', sapaadu: 'food', saapaadu: 'food', kooli: 'labour', coolie: 'labour', thanni: 'water', thaneer: 'water', paal: 'milk', poo: 'flowers', pookal: 'flowers', vandi: 'vehicle' };
/** Things paid for, never a person: "courier ku 150". */
const THING = /^(courier|parcel|toll|xerox|print ?outs?|printing|parking|flowers?|poo|pookal|thanni|water|paal|milk|tiffin|lunch|dinner|snacks|ticket|bus|taxi|cab|gas|cylinder|garbage|pooja|poojai|donation|bonus|medicine|marundhu|hospital|school|service|repair|cleaning)$/;

/** Things money is spent on, never given to: "printer ku ink", "bike ku petrol". */
const EQUIPMENT = /^(printer|computer|laptop|system|machine|motor|generator|bike|van|lorry|car|vandi|vehicle|tempo|scooter|fan|ac|fridge|phone|mobile|godown|building)$/;

/** Every way of writing "I / we gave, sent, paid" as the one the readers know, and the ending taken off a name. */
const PAY: [RegExp, string][] = [
  [/^[kg][uo]du(?:t+h+)(?:u?t+|uk+it+|iruk+)?(?:en|om|ohm|ein|achu|a+chu|athu|adhu|iyachu)$/, 'kuduthen'],
  [/^an+u?p+(?:in|it+|ich|iy|iruk+|ut+)(?:en|om|ohm|ein|achu|a+chu|uten|utom|ittom|itten)$/, 'anupinen'],
  [/^kat+(?:in|it+|iy|iruk+|ut+)(?:en|om|ohm|ein|achu|a+chu|adhu|athu)$/, 'kattinen'],
  [/^po(?:t+|t+ut+|t+iruk+)(?:en|om|ohm|ein|achu|a+chu|adhu|athu)$/, 'potten'],
  [/^(?:sel+avu|selav)(?:ach?u|a+chu|anathu|panni?t?en|pannom)$/, 'selavu'],
];
function plainPaying(text: string): string {
  let hit = false;
  const s = text.replace(/[a-z]+/g, (w) => { const v = PAY.find(([re]) => re.test(w))?.[1]; if (v) hit = true; return v ?? w; });
  if (!hit || /selavu/.test(s)) return text.replace(/(?<![a-z])parcel (?:anup+ina |potta )?selavu/g, 'paid for parcel charges').replace(/(?<![a-z])parcel (?:ku|kku)(?![a-z])/g, 'parcel charges').replace(/(?<![a-z])(edutha|potta|poatta|adicha|kudutha|panna|pona|vantha|vandha|kattina|vangina|anupina|anuppina) (?=selavu)/g, '');
  return s.replace(/(?<![a-z])(panam|panatha|thogai)(?![a-z])/g, ' ').replace(/ {2,}/g, ' ').replace(/[a-z]+/g, (w) => split(w).join(' '))
    // "courier ku 150 kuduthen": what for, not who.
    .replace(/(?<![a-z])([a-z]+(?: [a-z]+)?) (?:ku|kku|ukku|ikku)(?![a-z])/g, (m, a: string) => { const last = a.split(' ').at(-1)!; if (THING.test(last)) return `for ${a}`; return isOnlyCost(a) || isOnlyCost(last) ? (isOnlyCost(a) ? `for ${a}` : `${a.slice(0, -last.length)}for ${last}`) : m; });
}

const NUMBERS: Record<string, string> = { ayiram: '1000', orayiram: '1000', rendayiram: '2000', irandayiram: '2000', movayiram: '3000', muvayiram: '3000', nalayiram: '4000', anjayiram: '5000', ayayiram: '5000', arayiram: '6000', ezhayiram: '7000', elayiram: '7000', etayiram: '8000', onbadhayiram: '9000', pathayiram: '10000', nuru: '100', noru: '100', irunuru: '200', irunoru: '200', munuru: '300', munoru: '300', nanuru: '400', nanoru: '400', ainuru: '500', ainoru: '500', anuru: '500', anoru: '500' };
/** Wordings of several words that say one plain thing, before the verbs are read. */
function prepared(s: string): string {
  let t = s
    // "1 lakh", "5k": one figure, so that no rule can take the number without its size.
    .replace(/(?<![\d.,a-z])(\d+(?:\.\d+)?) ?(k|lakhs?|lacs?)(?![a-z])/g, (_, n: string, u: string) => String(Math.round(Number(n) * (u === 'k' ? 1e3 : 1e5))))
    .replace(/(?<![a-z])(gst|tds|pf|esi) (?:payment|amount|panam) (?=\d)/g, '$1 ')
    .replace(/(?<![a-z])(?:courier parcel|parcel courier)(?![a-z])/g, 'courier')
    .replace(/(?<![a-z])owner (?:money|panam|kaasu)(?= )/g, 'own money')
    .replace(/(?<![a-z])(?:temple|kovil|koil) pooja(?![a-z])/g, 'pooja')
    .replace(/(?<![a-z])(\d+(?:\.\d+)?) ?(?:tons?|bags?|box|boxes|kgs?) (?=(?:credit|kadan)(?![a-z]))/g, 'goods ')
    .replace(/(?<![a-z])net banking/g, 'netbanking')
    .replace(/(?<![a-z])(?:advance|loan|salary) (?:illa|illai)(?:,| summa)? ?/g, '')
    .replace(/(?<![a-z])[kg][uo]duth?t?h?u (?=anup[a-z]*(?:en|om|achu)(?![a-z]))/g, '')
    .replace(/ [a-z]+ nu son+[a-z]*,? (?=.*(?:vandh|vanth|kidai|kedai))/g, ' ')
    .replace(/(?<![a-z])(hdfc|sbi|icici|axis|canara|iob|bank|account) la credit\s*$/g, '$1 la vandhuchu')
    .replace(/(?<![a-z])(?:in[dt]h?a (?:month|masam|maasam|masa) )?(gst|tds|pf|esi) challan(?![a-z])/g, '$1')
    .replace(/(?<![a-z])(?:mootai|moota|mutta|load) (?:thook|thuk|erak|irak|yeth)[a-z]*(?: aal[a-z]*)?(?: ku| kku)?(?= )/g, 'loading charges')
    .replace(/(?<![a-z])[a-z]{2,} courier (?=ku |kku )/g, 'courier ')
    .replace(/^(ve+[dt]+u? ?k*u? .*) (?:wife|amma|appa|ponnu|paiyan|husband) kit*a(?![a-z])/g, '$1')
    // "cash kuduthu eduthen", "gpay pottu eduthen", "vaangi gpay panniten": paid, and taken: bought.
    .replace(/(?<![a-z])((?:cash|kaasu|kasu|panam) (?:kuduthu|koduthu)|(?:gpay|phonepe|paytm|upi|neft|cheque|cash) (?:pan+i|pot+u|potu|kuduthu)) (.*?)edut+h?[a-z]*(?:en|om|achu)(?![a-z])/g, (_, how: string, mid: string) => `${how.split(' ')[0]!.replace(/^(kaasu|kasu|panam)$/, 'cash')} ${mid}vanginen`)
    .replace(/(?<![a-z])va+ngi (gpay|phonepe|paytm|upi|neft|rtgs|cheque|cash|bank)(?: la)? (?:pan+|pot+|kudut+h?|anup+)[a-z]*/g, 'vanginen $1')
    .replace(/(?<![a-z])for sale(?![a-z])/g, 'for resale')
    .replace(/(?<![a-z])kai ?ma+t+h?u(?![a-z])/g, 'kadan')
    .replace(/(?<![a-z])(?:settle pan+[a-z]*(?:en|om|achu)|mudichi?t+[a-z]*(?:en|om)|mudichach?u)(?![a-z])/g, 'kuduthen')
    .replace(/(?<![a-z])(?:settle pan+[a-z]*(?:ar|aru|anga|an)|mudichi?t+(?:ar|aru|anga|an))(?![a-z])/g, 'kuduthar')
    .replace(/(?<![a-z])(\d+ days? credit|credit (?:la|bill|ku|ah))(?![a-z])/g, 'credit')
    .replace(/(?<![a-z])(innaiku|inniku|today|nethu|yesterday|morning to night) business (?=\d)/g, (_, d: string) => `${d.startsWith('morning') ? 'innaiku' : d} sales `)
    .replace(/(?<![a-z])(?:thambi|annan|akkaa) (?=[a-z]{3,} (?:ku|kitta|kita)(?![a-z]))/g, '')
    .replace(/(?<=\d),(?=\d)/g, '')
    .replace(/(?<![a-z])([a-z]*(?:a+yiram|nu+ru|no+ru))(?![a-z])/g, (m) => NUMBERS[m.replace(/(.)\1+/g, '$1')] ?? m)
    .replace(/^[a-z ]{3,30} (?:illa|illai),\s*/, '') // "Pothys illa, namma Selvaraj kitta": not that one
    .replace(/(?<![a-z])(?:kaila|kaiyila|kaiyla|kaila irundhu|kalla(?:la)?|galla(?:la)?|kalla petti)(?: la)?(?: iru?n[dt]?hu)?(?![a-z])/g, 'cash')
    .replace(/(?<![a-z])(gpay|phonepe|paytm|upi|neft|rtgs|imps|cheque|chq|cash|transfer) (?:pan+i|pot+u|potu|kuduthu|koduthu)(?= )(?! v[iu]t)/g, '$1')
    .replace(/(?<![a-z])ledger la|account la ezhu[td]h?[a-z]*|(?<![a-z])(?:ka?nak+u la )?ezhu[td]h?i[a-z]*/g, 'kadan')
    .replace(/(?<![a-z])(?:kaasu|kasu|panam|payment|amount) (?:apram|aprom|apuram|appuram|pinnadi|later)(?! ?[a-z]*(?:thar|kudu))(?![a-z])/g, 'kadan')
    .replace(/(?<![a-z])(gst|tds|pf|esi) (\d[\d.]*) challan/g, '$1 $2')
    .replace(/(?<![a-z])(vangi[a-z]*|vangu[a-z]*) account la (?:vandh|vanth)[a-z]*/g, '$1 bank')
    .replace(/(?:^|(?<=(?<!tea) ))kadai (?=(?:mobile|phone|internet|wifi|insurance|electricity|eb|current|cleaning|tax|licen[cs]e)(?![a-z]))/g, '')
    .replace(/(?<![a-z])(gpay|phonepe|paytm|upi|neft|rtgs|cheque|cash|hdfc|sbi|icici|axis|bank|account) (?:la|ah|le)\s*$/g, '$1')
    .replace(/(?<![a-z])loan (?=va+ng)/g, 'kadan ')
    .replace(/(?<![a-z])kai (?=(?:kaasu|kasu|panam))/g, 'cash ')
    .replace(/(?<![a-z])(xerox|photo ?copy|print ?out) (?:eduka|edukka|edutha|edukurathuku)(?![a-z])/g, '$1')
    .replace(/(?<![a-z])next (?:week|month) (?=thar|kudu|pay)/g, 'apram ')
    .replace(/(?<![a-z])(stock|sarakku|saraku|porul|goods|material) ?(?:ku|kku) (\d+(?:\.\d+)?) (?:rs |rubai |rubaai )?sel+avu(?: pan+[a-z]+| a+chu)?/g, 'purchased goods $2')
    .replace(/(?<![a-z])(?:auto|van|lorry|bike|car|vandi|tempo|jeep|scooter) ?(?:ku|kku) (?=(?:petrol|diesel)(?![a-z]))/g, '')
    .replace(/(?<![a-z])(?:sarakku|saraku|load|goods|stock|porul) (?:erakk?a|irakk?a|yetha|ethha|etha|erakkina|erakina) ?(?:ku |kku )?(?:kooli|coolie|cooli|koolie|labour)?(?![a-z])/g, 'loading charges')
    .replace(/(?<![a-z])(clean|print|repair|service|paint|wash|pack|polish) (?:panna|pannathuku|pannadhuku|panrathuku|pannina|pannathukku)(?![a-z])/g, (_, w: string) => (/^(clean|print|paint|wash|pack|polish)$/.test(w) ? `${w}ing` : w))
    .replace(/(?<![a-z])(clean|print|paint|wash|pack|polish) (?=pan+)/g, '$1ing ');
  // "courier ku 230 aachu": it cost that much.
  t = t.replace(/^(.*?)(?<![a-z])([a-z]+(?: [a-z]+)?) (?:(?:ku|kku|panna|charges?) )?(\d[\d.]*k?)((?: rs| rubai| rubaai)?) (?:a+ch+u|a+giduchu|sel+avu(?: a+chu)?)(?![a-z])/, (m, pre: string, what: string, n: string, _u: string) => (THING.test(what.split(' ').at(-1)!) || isOnlyCost(what) ? `${pre}paid for ${what} ${n}` : m));
  // "sarakku vangunom 5600 cash kuduthu": bought, having paid.
  if (/(?<![a-z])(?:va+ng[iuy]|edut+h?)[a-z]+/.test(t)) t = t.replace(/ (?:panam |kaasu )?[kg][uo]du(?:th+u|th+uttu|th+utu)(?![a-z])/g, ' ');
  // "2 load sarakku … 18500": how many, not how much.
  if ((t.match(/\d[\d,.]*/g) ?? []).length > 1) t = t.replace(/(?<![\d,.])\d{1,3} ?(?:loads?|bags?|box(?:es)?|kgs?|kilo|pcs?|pieces?|litres?|ltrs?|nos|dozens?|mootai|moota|mutta|pers?|peru?ku|peru?k+u|peru|aal|persons?)(?![a-z])(?: ku(?![a-z]))?/g, (m, at: number) => (/(?:rs\.? ?)$/.test(t.slice(0, at)) ? m : ' '));
  // One small bare number beside the amount is a count: "saree 3 vithen 5400", "moota 10 … 14500".
  const all = [...t.matchAll(/(?<![\d.a-z])(\d+(?:\.\d+)?)(?![\d.])(?! ?(?:k|l|lakhs?|lacs?|rs|rupees?|rubai|rubaai|%|th|st|nd|rd|days?)(?![a-z]))/g)];
  const figures = t.match(/\d+(?:\.\d+)?/g) ?? [];
  if (figures.length === 2 && all.length === 1 && Number(all[0]![1]) <= 60 && /\d ?(?:k|lakhs?|lacs?)(?![a-z])/.test(t)) t = t.slice(0, all[0]!.index) + t.slice(all[0]!.index + all[0]![1]!.length);
  if (figures.length === 2 && all.length === 2 && !/(?<![a-z])(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|date|on \d)/.test(t)) {
    const [a, b] = all.map((m) => Number(m[1])) as [number, number], small = a < b ? all[0]! : all[1]!;
    if (Math.min(a, b) <= 60 && Math.max(a, b) >= 100 && Number.isInteger(Math.min(a, b))) t = t.slice(0, small.index) + t.slice(small.index + small[1]!.length);
  }
  // "Naveen 600 kaasu kuduthan", "vangiten 5000 kaasu": in money, when no other way is said ("panam" is any money).
  if (!/(?<![a-z])(?:cash|gpay|phonepe|paytm|upi|neft|rtgs|imps|cheque|chq|card|bank|account|online|transfer|netbanking|hdfc|sbi|icici|axis|canara|iob|kvb)(?![a-z])/.test(t) && /\d/.test(t) && !/(?<![a-z])(?:sondha|sontha|own|en|enga|innum|inum) (?:kaasu|kasu)|(?:kaasu|kasu) (?:innum|inum|apram|varala|tharala|kudukala)/.test(t)) t = t.replace(/(?<![a-z])(?:kaasu|kasu)(?![a-z])/, 'cash');
  return t === s ? s : t.replace(/ {2,}/g, ' ').trim();
}

/** The message in plain English; as it was when it has none of these verbs or cannot be told. Lower case in and out. */
export function tanglishToEnglish(given: string): string {
  // Already English ("paid 1600 garbage collection charges"): the usual rules read it as it is.
  if (/(?<![a-z])(?:paid|received|bought|purchased|sold|gave|sent)(?![a-z])/.test(given) && !(given.match(/[a-z]+/g) ?? []).some((w) => verbForm(w) || BUY.test(w) || SELL.test(w) || GOT.test(w) || THEY.test(w) || NOT.test(w) || LATER.test(w) || TO.has(w) || FROM.has(w) || GOODS.test(w) || MONEY.has(w) && !/^(money|amount|amt|payment)$/.test(w) || /^(illa|kadan|illai|credit)$/.test(w))) return given;
  const said = prepared(given).replace(/(?<![a-z])net+ (?=bill|recharge)/g, 'internet ').replace(/(?<![a-z])credit (a+(?:ch)?chu|a+(?:ch)?chi|a+giduchu|a+yiduchu|a+giruku)(?![a-z])/g, 'vandhuchu');
  const { text, lost } = plainVerbs(said);
  if (lost) return `not yet paid: ${said}`;
  const raw = text.replace(/google pay|g pay|g-pay/g, 'gpay').replace(/phone pe(?![a-z])/g, 'phonepe').replace(/(?<![a-z])mun panam(?![a-z])/g, 'advance').replace(/\?/g, ' ? ');
  const toks = raw.split(/[\s,;:!()"]+/).map((w) => w.replace(/^[.'_*-]+|[.'_*-]+$/g, '')).filter(Boolean).flatMap((w) => (/^[a-z]+$/.test(w) ? split(w) : [w]));
  const at = (re: RegExp) => toks.findIndex((w) => re.test(w));
  const has = (re: RegExp) => at(re) >= 0;
  const did = { buy: has(BUY), sell: has(SELL), sales: has(SALES_NOUN), got: has(GOT), they: has(THEY), did: has(DID), took: has(TOOK), put: has(PUT), not: has(NOT), later: has(LATER), ask: has(ASK) || (toks.includes('?') && toks.some((w) => verbForm(w) || GOT.test(w))) };
  const pays = toks.some((w) => /^(kuduthen|anupinen|kattinen|potten|pannen)$/.test(w));
  const goodsSaid = toks.some((w) => GOODS.test(w));
  // "sarakku vanga 4700 kuduthen": given to buy. "stock kuduthom kadanukku": goods given on credit are sold.
  if (goodsSaid && pays && toks.includes('vanga')) { did.buy = true; did.later = false; }
  // "Oli Traders kitta goods eduthom": taken from a supplier is bought.
  if (goodsSaid && did.took && toks.some((w) => /^(kitta|kita|kitte|kittae|kitte)$/.test(w))) did.buy = true;
  const firm = /(?<![a-z])(?:traders?|agenc(?:y|ies)|stores?|enterprises?|textiles?|mills?|hardwares?|electricals?|distributors?|suppliers?|industries|mart|steels?|wholesale|company)(?![a-z])/.test(text);
  const owed = toks.some((w) => w === 'credit' || w === 'kadan');
  const firmName = /(?:^|(?<=(?:purchase|from|stock|goods|sarakku) ))((?:[a-z]+ ){1,2}(?:traders?|agenc(?:y|ies)|stores?|enterprises?|textiles?|mills?|hardwares?|electricals?|distributors?|suppliers?|industries|mart|steels?))(?![a-z])/.exec(text)?.[1] ?? null;
  if (owed && firmName && !did.sell && !toks.some((w) => TO.has(w)) && (goodsSaid || toks.includes('purchase'))) did.buy = true;
  // Goods that came, and were paid for or are still owed for, are bought.
  if (goodsSaid && did.got && !did.sell && !did.they && (did.not || pays || (owed && firm))) did.buy = true;
  if (goodsSaid && /(?<![a-z])received(?![a-z])/.test(text) && owed && firm) did.buy = true;
  // "Kaveri Mills kitta nool 62000 credit": a business, a thing and credit, with no verb.
  if (firm && owed && !pays && !did.sell && !did.sales && !did.they && toks.some((w, i) => /^(kitta|kita|kitte)$/.test(w) || (w === 'la' && /^(traders?|agenc(y|ies)|stores?|enterprises?|textiles?|mills?|hardwares?|electricals?|distributors?|mart)$/.test(toks[i - 1] ?? '')))) did.buy = true;
  if (firm && did.took && toks.some((w) => /^(kitta|kita|la)$/.test(w))) did.buy = true;
  // "Sekar vandhu 5000 vaangitu ponaru": he took money. "Kumaran 950 ku saaman eduthutu ponaru": he took goods, sold to him.
  if (toks.some((w) => /^(vanginar|eduthar)$/.test(w)) && !toks.some((w) => FROM.has(w))) {
    const n: string[] = [];
    for (const w of toks.filter((x) => !/^(vandhu|vanthu|vandh?u|customer|sir|anna|akka)$/.test(x))) { if (isNum(w) || MODES.has(w) || GOODS.test(w) || DAYS.has(w) && !n.length || TO.has(w) || /^(credit|kadan|on|in|la)$/.test(w)) { if (n.length) break; continue; } n.push(w); if (n.length > 3) break; }
    const amt = toks.filter((w) => isNum(w) || isUnit(w) && /^(k|lakhs?|rs)$/.test(w)).join(' '), how = toks.find((w) => MODES.has(w));
    if (n.length && n.length <= 3 && amt && !n.some((w) => verbForm(w) || EXPENSE_HEAD_WORDS[w])) return goodsSaid ? `sold goods ${amt} to ${n.join(' ')} ${owed || !how ? 'on credit' : `by ${how}`}` : `paid ${amt} to ${n.join(' ')}${how ? ` by ${how}` : ''}`;
  }
  // "Durai kuduthadhu 7k cash": the name first, with no ending: he gave it.
  if (/^[a-z]{3,}(?: [a-z]{3,})?(?: \d[\d,.]*k?)? [kg][uo]du[td]h?(?:a[td]h?u|uchu)(?![a-z])/.test(given) && !toks.some((w) => TO.has(w) || FROM.has(w)) && !EXPENSE_HEAD_WORDS[toks[0]!] && !goodsSaid && !isOnlyCost(toks[0]!)) return tanglishToEnglish(given.replace(/(?<![a-z])[kg][uo]du[td]h?(?:a[td]h?u|uchu)(?![a-z])/, 'kuduthar'));
  // "Ravi ku 5 bag credit la kuduthen": a quantity given to someone on credit is goods sold.
  if (owed && !did.buy && toks.some((w) => TO.has(w)) && /(?<![a-z])(?:bags?|box|boxes|kgs?|goods|saree|sarees|dozen|moota|mootai|pieces?|pcs)(?![a-z])/.test(prepared(given.replace(/\d+ ?(?=bag|box|kg|dozen|moota|piece|pcs)/, 'goods '))) && !did.not && !did.ask && !did.later) did.sell = true;
  // "collection 25k hdfc la deposit panniten"
  if (toks.includes('deposit') && did.did && toks.some((w, i) => (w === 'bank' || BANKS.has(w)) && /^(la|ku)$/.test(toks[i + 1] ?? ''))) return `deposited cash ${toks.filter((w) => isNum(w) || isUnit(w)).join(' ')} in ${toks.find((w) => BANKS.has(w)) ?? ''} bank`.replace('  ', ' ');
  // "arisi 10 moota eduthen", "vegetables market la 2300 ku eduthen": goods, a quantity or a market, taken for money.
  if (did.took && !toks.some((w) => HOME.test(w) || w === 'atm' || w === 'loan' || w === 'kadan' && !goodsSaid) && !toks.some((w, i) => (w === 'bank' || BANKS.has(w)) && toks[i + 1] === 'la') && (goodsSaid || /(?<![a-z])(?:market|santhai|sandhai|mandi) la(?![a-z])/.test(text))) did.buy = true;
  // "10000 kuduthachu enaku", "Kalai kuduthathu 5k": given to me; the name first with no ending is who gave.
  if (toks.includes('kuduthen') && toks.some((w) => /^(enaku|enakku|namaku|namakku|engaluku|engalukku|me|us)$/.test(w)) && !toks.some((w) => TO.has(w))) return tanglishToEnglish(text.replace(/(?<![a-z])kuduthen(?![a-z])/, 'kuduthar'));
  // Goods sent or handed to someone who owes for them are sold.
  if (goodsSaid && !did.buy && toks.includes('anupinen') && toks.some((w) => TO.has(w)) && (did.later || did.not || toks.some((w) => w === 'kadan' || w === 'credit'))) did.sell = true;
  if (goodsSaid && toks.includes('kuduthen') && !did.buy) {
    if (toks.some((w) => w === 'kadan' || w === 'credit')) did.sell = true; else return `not yet paid: ${said}`;
  }
  // "order kuduthom": ordered, nothing paid ("order ku advance kuduthom" is).
  if (toks.some((w, i) => w === 'order' && /^(kuduthen|potten|pannen|anupinen|kuduthar)$/.test(toks[i + 1] ?? '')) || (toks.includes('order') && toks.includes('kuduthar') && toks.some((w) => /^(delivery|deliver)$/.test(w)))) return `not yet paid: ${said}`;
  if (goodsSaid && toks.some((w) => /^vi(?:t+h+)(?:a|atha|athu|athula|athuku|athukku|adhula)$/.test(w))) did.sell = true;
  // "Queen Traders kitta irundhu material vandhuchu kadanukku": goods that came on credit are bought.
  if (goodsSaid && did.got && !did.sell && toks.some((w) => w === 'kadan' || w === 'credit') && toks.some((w) => /^(kitta|kita|kitte)$/.test(w))) did.buy = true;
  // "vangina kadan 5000 thirupi kuduthachu": a loan paid back.
  const again = /(?<![a-z])thiru(?:p+i|mbi|mba|pi)(?![a-z])/.test(text) && toks.some((w) => /^(kadan|loan)$/.test(w));
  if (again && pays) {
    const n = toks.findIndex((w) => /^(kitta|kita|kitte|ku)$/.test(w)), who = n > 0 && !/^(kadan|loan)$/.test(toks[n - 1]!) ? toks[n - 1]! : null, how = toks.find((w) => MODES.has(w) && w !== 'la');
    return [`repaid loan ${toks.filter(isNum).join(' ')}`, who && `to ${who}`, how && `by ${how}${BANKS.has(how) ? ' bank' : ''}`].filter(Boolean).join(' ');
  }
  // "Thirumalai Agencies la irundhu 11200 saaman credit": goods from someone, on credit, with no verb.
  if (!Object.values(did).some(Boolean) && goodsSaid && toks.some((w) => w === 'credit' || w === 'kadan') && /(?<![a-z])(?:kitta|kita|kitte|la iru?n[dt]?h?u)(?![a-z])/.test(toks.join(' '))) did.buy = true;
  // "paiyan school fees ku 12000 eduthen": the family's.
  if (did.took && /(?<![a-z])(?:school|college|tuition) fees?(?![a-z])/.test(text)) return `drawings for personal use ${toks.filter(isNum).join(' ')}${toks.includes('cash') ? ' by cash' : ''}`;
  if (!did.buy && toks.some((w) => /^(supply|supplied|delivery|delivered)$/.test(w)) && toks.some((w) => TO.has(w)) && (did.not || (goodsSaid && owed))) did.sell = true;
  if (did.sales && owed && !did.buy && toks.some((w) => TO.has(w))) did.sell = true;
  const any = Object.values(did).some(Boolean);
  // "courier charge 180 cash", "phone recharge 299": only the name of a cost and an amount, so it was paid. Work a trade
  // may itself be paid for (a service, a repair, printing) does not say which way, and waits.
  if (!any && toks.some(isNum)) {
    const what = toks.filter((w) => !isNum(w) && !isUnit(w) && !MODES.has(w) && !DAYS.has(w) && !/^(mon|tues|wednes|thurs|fri|satur|sun)day$|^(rs|la|ku|anupa)$/.test(w)).map((w) => (w === 'saman' || GOODS.test(w) ? 'items' : (FIX[w] ?? w))).join(' ');
    if (what && !/(?<![a-z])(service|servicing|repairs?|printing|stitching|works?|installation|hire|rent|rental|commission|loan|emi|advance)(?![a-z])/.test(what) && (isOnlyCost(what) || /^(?:parcel )?courier(?: charges?)?$|^parcel$|^(?:phone|mobile|jio|airtel|vi|bsnl|internet|wifi|broadband|net) recharge$/.test(what))) {
      const how = toks.filter((w) => MODES.has(w));
      return ['paid for', what, toks.filter((w) => isNum(w) || isUnit(w)).join(' '), ...how.map((w) => `by ${w}${BANKS.has(w) ? ' bank' : ''}`), toks.some((w) => /^(nethu|nethiku|yesterday)$/.test(w)) ? 'yesterday' : ''].filter(Boolean).join(' ');
    }
  }
  if (toks.includes('withdraw') && toks.some((w) => w === 'bank' || w === 'atm' || BANKS.has(w)) && !did.not && !did.later && !did.ask && /[ae]n$|om$/.test(toks.at(-1)!)) return `withdrew cash from bank ${toks.filter((w) => isNum(w) || isUnit(w)).join(' ')}`;
  if (!any && !(/^kat+(in|it+|iy|ut+)/.test(toks.find((w) => /^kat+(in|it+|iy|ut+)/.test(w)) ?? '') && toks.includes('cash') && toks.includes('la'))) return plainPaying(text);

  // ---- take the sentence apart: who, how, when, and the rest in the order it was said
  const rest: string[] = [], tail: string[] = [], days: string[] = [];
  let to: string | null = null, from: string | null = null, credit = false, self = false, fromBank = false, toBank = false;
  const verb = (w: string) => BUY.test(w) || SELL.test(w) || GOT.test(w) || THEY.test(w) || DID.test(w) || TOOK.test(w) || PUT.test(w) || NOT.test(w) || LATER.test(w) || ASK.test(w);
  const plainVerb = (w: string) => /^[kg][uo]du(th|tth)|^anup+(in|it|iy|ich)|^kat+(in|iy|it)/.test(w);
  const named = (w: string) => !isNum(w) && !isUnit(w) && !MODES.has(w) && !DAYS.has(w) && !MONEY.has(w) && !GOODS.test(w) && !NOISE.has(w) && !NOT_NAME.has(w) && !EXPENSE_HEAD_WORDS[w] && !verb(w) && !plainVerb(w) && !SALES_NOUN.test(w) && !TO.has(w) && !FROM.has(w) && !HOME.test(w) && !SELF.has(w) && !FIX[w] && w !== '?';
  const back = (): string | null => {
    const got: string[] = [];
    while (rest.length && got.length < 4 && (named(rest.at(-1)!) || (/^(customer|supplier|staff|driver)$/.test(rest.at(-1)!)))) got.unshift(rest.pop()!);
    return got.length ? got.join(' ') : null;
  };
  for (let i = 0; i < toks.length; i++) {
    const w = toks[i]!, next = toks[i + 1] ?? '';
    if (DAYS.has(w)) { days.push(/^(y|ni|ne)/.test(w) ? 'yesterday' : 'today'); continue; }
    if (/^(kadan|udhar|udhaar|kadanaa|kadana|kadanla)$/.test(w) || (w === 'credit' && !GOT.test(next) && next !== 'card')) { credit = true; if (TO.has(next) || next === 'la' || next === 'ah') i++; continue; }
    if (SELF.has(w)) { self = true; continue; }
    if (MODES.has(w)) {
      const isBank = w === 'bank' || w === 'account' || BANKS.has(w);
      if (next === 'la' && TAIL.test(toks[i + 2] ?? '')) { fromBank ||= isBank; i += 2; } else if (next === 'la' || TO.has(next)) { toBank ||= isBank; i++; } else if (TAIL.test(next)) { fromBank ||= isBank; i++; }
      tail.push(w); continue;
    }
    if (w === 'atm') { fromBank = true; if (next === 'la') i++; if (TAIL.test(toks[i + 1] ?? '')) i++; continue; }
    if (FROM.has(w)) { const n = back(); if (TAIL.test(next)) i++; if (n) from ??= n; continue; }
    if (TO.has(w)) {
      const prev = rest.at(-1) ?? '';
      if (isNum(prev) || isUnit(prev)) continue; // "200 ku": worth 200
      if (OWN_PLACE.has(prev)) { rest.pop(); continue; } // for the shop
      if (EXPENSE_HEAD_WORDS[prev] || HOME.test(prev) || FIX[prev]) continue;
      if (THING.test(prev) || EQUIPMENT.test(prev)) continue;
      const n = back(); if (n) to ??= n; continue;
    }
    // "wholesale kadai la": where it was bought, not from whom.
    if (w === 'la' && /^(wholesale|kadai|kada|shop|market|store|mall|santhai|sandhai)$/.test(rest.at(-1) ?? '')) { rest.pop(); if (/^(wholesale|retail|local|pakkathu|pakathu|nearby|periya|chinna)$/.test(rest.at(-1) ?? '')) rest.pop(); continue; }
    if (w === 'la' && rest.length && named(rest.at(-1)!)) { const n = back(); if (TAIL.test(next)) i++; if (n && !/^(shop|kadai|market|stores?|super ?market)$/.test(n)) from ??= n; continue; }
    if (NOISE.has(w) || TAIL.test(w)) continue;
    rest.push(w);
  }
  // "Suresh 6000 cash kuduthar", "Prakash panam vandhachu": the name said first, with no ending of its own.
  const leading = (): string | null => {
    const got: string[] = [];
    if (/^(customer|supplier)$/.test(rest[0] ?? '') && named(rest[1] ?? '')) rest.shift();
    while (rest.length && got.length < 4 && named(rest[0]!)) got.push(rest.shift()!);
    return got.length ? got.join(' ') : null;
  };
  const goods = rest.some((w) => GOODS.test(w));
  // "Tara kitta 1850 phonepe la vangiten": nothing bought is named, so it is money taken; from a shop it may be either.
  const shop = /(?<![a-z])(traders?|agenc(y|ies)|stores?|enterprises?|textiles?|mart|industries|suppliers?|company|co|shop|steels?|hardwares?)(?![a-z])/.test(from ?? '');
  const money = rest.some((w) => MONEY.has(w)) || tail.includes('cash') || (!!from && !shop && !credit && rest.every((w) => isNum(w) || isUnit(w) || verb(w)));
  const words = () => rest.filter((w) => !/^na+lai?k+u$/.test(w) && !verb(w) && !MONEY.has(w) && !SALES_NOUN.test(w) && !plainVerb(w)).map((w) => (GOODS.test(w) && !/^(materials?|stocks?|items?|products?)$/.test(w) ? 'goods' : (FIX[w] ?? w)));
  const by = () => { const b = tail.filter((w) => BANKS.has(w)), m = tail.filter((w) => !BANKS.has(w) && !(b.length && /^(bank|account)$/.test(w))); return [...new Set([...m, ...b])].map((w) => (w === 'account' ? 'bank' : w)).map((w) => `by ${w}${BANKS.has(w) ? ' bank' : ''}`); };
  const out = (...p: (string | null | false | string[])[]) => [...p.flat().filter(Boolean), ...days].join(' ').replace(/\s+/g, ' ');
  // Goods named with a use nobody sells ("pooja saaman", "cleaning saaman", "stationery items"): a cost, not stock.
  if (did.buy && !credit && !from && toks.some((w) => HOME.test(w))) return out('drawings for personal use', rest.filter((w) => isNum(w) || isUnit(w)), by());
  if (did.buy && !credit && !from && goods) {
    const use = words().filter((w) => !isNum(w) && !isUnit(w) && !GOODS.test(w));
    if (use.length && !toks.some((w) => /^(stock|load|lot|ma+l|sar[au]+k+u)$/.test(w)) && use.every((w) => EXPENSE_HEAD_WORDS[w] || THING.test(w) || isOnlyCost(w))) return out('paid for', [...use, ...words().filter(isNum)], by());
  }
  const buying = did.buy && (goods || words().some((w) => !isNum(w) && !isUnit(w) && !NOT_NAME.has(w)));

  // ---- nothing has happened yet, or it is asked for
  if (did.ask || (did.later && !did.buy && !did.sell)) return `not yet paid: ${text}`;
  const unpaid = did.not || did.later;
  if (unpaid && !did.buy && !did.sell && !did.sales && !(toks.includes('purchase') && toks.includes('pannen'))) return `not yet paid: ${text}`;
  if (unpaid && toks.some((w) => /^(va+ngal|vik+al)/.test(w))) return `not yet paid: ${text}`;
  if (unpaid) credit = true;

  // ---- goods sold, goods bought
  if (toks.includes('vanginar')) return text; // someone else bought: from us, or for us?
  if (did.sell || (did.sales && !did.buy)) {
    const w = words(), who = to ?? from;
    if (did.sell && goods) return out('sold goods', w.filter((x) => isNum(x) || isUnit(x)), who && ['to', who], credit ? 'on credit' : by());
    if (did.sell) return out('sold', goods || w.some((x) => !isNum(x) && !isUnit(x)) ? w : ['goods', ...w], who && ['to', who], credit ? 'on credit' : by());
    return out('sales', w.filter((x) => !/^sales?$/.test(x)), who && ['to', who], credit ? 'on credit' : by());
  }
  if (did.took && goods && from) return out('purchased', words(), ['from', from], credit ? 'on credit' : by());
  if (did.buy) {
    if (buying) {
      const w = words().filter((x) => x !== 'vanga'), who = from ?? (pays ? to : null) ?? (credit ? firmName : null);
      if (pays && !from) to = null;
      if (rest.some((x) => /^vi[rk]+ka$/.test(x))) return out('purchased goods', w.filter((x) => isNum(x) || isUnit(x)), 'for resale', who && ['from', who], credit ? 'on credit' : by());
      // "stationery vanginom", "staff ku sapadu vanginom": a cost paid, not goods to sell.
      if (!goods && !credit && (w.some((x) => EXPENSE_HEAD_WORDS[x] || isOnlyCost(x)) || isOnlyCost(w.filter((x) => !isNum(x) && !isUnit(x)).join(' ')))) return out('paid for', w, to && ['to', to], who && ['to', who], by());
      // Called goods, or taken on credit from a business: goods, whatever they are ("medicine stock", "wire bundle").
      const only = w.filter((x) => isNum(x) || isUnit(x));
      if (!to && (goods && !w.some((x) => /^(office|staff|raw)$/.test(x)) || (credit && who))) return out('purchased goods', only, who && ['from', who], credit ? 'on credit' : by());
      return out('purchased', w, to && ['for', to], who && ['from', who], credit ? 'on credit' : by());
    }
    const who = from ?? to;
    if (credit) return out('received loan', words(), who && ['from', who], by());
    if (money || rest.some((w) => /^(advance|munpanam|balance|baaki|bakki|baki|sambalam|vatti|interest|rent|vadagai)$/.test(w))) return out('received', words(), who && ['from', who], by());
    return text; // "Vel Agencies kitta 5000 vanginen": goods or money? Asked.
  }

  // ---- the owner's own money
  if (/(?<![a-z])(sondha|sontha|own|en|enga|own) (sondha |sontha |own |kai |cash )?(panam|kaasu|kasu|money|cash)(?![a-z])/.test(text) && (did.put || did.did || did.got) || (/(?<![a-z])mu(th|dh)ale+du(?![a-z])/.test(text) && !did.took)) return out('capital introduced', rest.filter(isNum), by());
  if (did.took && toks.some((w) => HOME.test(w))) return out('drawings for personal use', rest.filter((w) => isNum(w) || isUnit(w)), by());
  // "veetuku 5000 kuduthen": given at home. "naan 50000 kadai la potten": the owner's own money put in.
  if (pays && !to && !from && toks.some((w) => HOME.test(w)) && !words().some((w) => !isNum(w) && !isUnit(w) && !HOME.test(w) && !OWN_PLACE.has(w))) return out('drawings for personal use', rest.filter((w) => isNum(w) || isUnit(w)), by());
  if (did.put && !to && !goods && /(?<![a-z])(?:naan|nan|naa) /.test(text) && /(?<![a-z])(?:kadai|business|company) ?(?:la|ku|kku|account)(?![a-z])/.test(text) && !words().some((w) => !isNum(w) && !isUnit(w) && !OWN_PLACE.has(w))) return out('capital introduced', rest.filter(isNum), by());
  // ---- bank and cash
  if (!did.got && !did.they && !did.did && !did.took && toBank && !to && !from && !words().some((w) => !isNum(w) && !isUnit(w) && !OWN_PLACE.has(w))) return out('deposited cash', rest.filter((w) => isNum(w) || isUnit(w)), 'in bank', tail.filter((w) => BANKS.has(w)));
  if (!any) return plainPaying(text);
  if (did.took && fromBank) return out('withdrew cash from bank', rest.filter((w) => isNum(w) || isUnit(w)), tail.filter((w) => BANKS.has(w)));
  // "bus ticket 180 eduthen": taken, and paid for.
  if (did.took && !goods && words().some((w) => THING.test(w) || EXPENSE_HEAD_WORDS[w]) && !words().some((w) => /^(rent|salary|advance|loan)$/.test(w))) return out('paid for', words(), by());
  if (did.took) return text;
  if (did.put && !did.got && !did.they && !did.did) return plainPaying(text);

  // ---- "gpay pannen", "deposit pannom", "sales pannom"
  if (did.did) {
    const i = at(DID), what = toks.slice(0, i).reverse().find((w) => /^(vasool|collect|collection|deposit|withdraw|sales?|sell|purchase|order|return|cancel|refund|recharge|transfer|payment|pay|settle|book|booking|gpay|phonepe|paytm|upi|neft|rtgs|imps)$/.test(w));
    if (what === 'order' || what === 'cancel' || (what === 'book' && !toks.includes('bill')) || what === 'booking') return `not yet paid: ${text}`;
    const w = words().filter((x) => x !== what || what === 'recharge');
    if (what === 'vasool' || what === 'collect' || what === 'collection') return out('received', w, (from ?? to) && ['from', (from ?? to)!], by());
    if (what === 'deposit') return out('deposited cash', w.filter(isNum), 'in bank', tail.filter((x) => BANKS.has(x)));
    if (what === 'withdraw') return out('withdrew cash from bank', w.filter(isNum), tail.filter((x) => BANKS.has(x)));
    if (what === 'sales' || what === 'sale' || what === 'sell') return out('sold', goods ? w : ['goods', ...w], (to ?? from) && ['to', (to ?? from)!], credit ? 'on credit' : by());
    if (what === 'purchase') return out('purchased', goods || w.some((x) => !isNum(x) && !isUnit(x)) ? w : ['goods', ...w], from && ['from', from], credit ? 'on credit' : by());
    if (what === 'return' || what === 'refund') return text;
    return out(w.some((x) => !isNum(x) && !isUnit(x)) && !(to ?? from) ? 'paid for' : 'paid', w, (to ?? from) && ['to', (to ?? from)!], by());
  }
  // ---- money in
  if (did.got || did.they) {
    if (goods && !did.they) return `not yet paid: ${text}`; // goods came, no money
    if (did.they && to && !self) return text; // someone paid someone else
    const who = from ?? leading() ?? to ?? back();
    if (did.they && !who) return text;
    if (did.got && /^(paid|not)$/.test(rest[0] ?? '')) return text;
    if (did.got && rest.some((w) => /^sales?$/.test(w))) return out('sales', words().filter((x) => !/^sales?$/.test(x)), who && ['to', who], by());
    return out('received', credit && 'loan', words().filter((w) => !(w in EXPENSE_HEAD_WORDS) || !who || /^(rent|interest|commission)$/.test(w)), who && ['from', who], by());
  }
  return text;
}

const UNPAID = "(?:(?:but |and )?(?:(?:money |amount |payment )?(?:is |was |has |have )?(?:not|never) (?:yet )?(?:been )?(?:paid|given|received|settled|done)(?: yet| for it| till now| so far)*|(?:have|has)n'?t (?:yet )?(?:been )?paid(?: yet)?|didn'?t pay(?: yet)?|yet to (?:be )?(?:pay|paid|receive|received|settle)|unpaid|(?:payment |amount |money )(?:is )?(?:still )?pending|(?:will |to )?pay (?:it )?later|(?:will |shall )pay (?:it )?(?:tomorrow|soon|next (?:week|month))))";
/** "Purchased goods 640 from Ganesh Traders, not paid yet": bought (or sold) on credit. */
export function unpaidTrade(text: string): string {
  if (!/(?<![a-z])(purchased?|purchases|bought|sold|sales?)(?![a-z])/.test(text)) return text;
  return text.replace(new RegExp(`[\\s,.;-]*(?<![a-z])${UNPAID}(?![a-z])`, 'g'), ' on credit ');
}

/** Nothing was paid or received: the message says so itself. */
export const NOT_HAPPENED = /(?<![a-z])(?:not|never) (?:yet )?(?:been )?(?:paid|sent|given|received|transferred|settled)(?![a-z])|(?<![a-z])(?:have|has|had)n'?t (?:yet )?(?:been )?(?:paid|sent|given|received)(?![a-z])|(?<![a-z])(?:didn'?t|did not) (?:yet )?(?:pay|send|give|receive|get)(?![a-z])|(?<![a-z])yet to (?:be )?(?:pay|paid|send|sent|give|receive|received|get)(?![a-z])/;

const MODE_END = '(?:\\s+(?:by|in|through|via|as|on|to|our|the|cash|gpay|g pay|phonepe|paytm|upi|neft|rtgs|imps|cheque|transfer|online|bank|account|advance|balance|today|yesterday|rs|rupees|inr|sbi|hdfc|icici|axis|kotak|canara|iob|boi|pnb|bob|idbi|kvb|tmb|cub))*';
/**
 * "Suresh gave 6000 cash", typed: he gave it to the client. Null when it is not that plain: the client's own name, a
 * person speaking of themselves, someone paid ("to Ravi") or something paid for ("for tea") may be money going out.
 */
export function theyGave(text: string, ownName: string | null | undefined): string | null {
  const m = new RegExp(`^\\s*((?:[a-z.]+\\s+){1,4}?)(?:has |have )?(?:gave|sent|given|transferred|paid)\\s+(?:me\\s+|us\\s+)?((?:rs\\.?\\s*|₹\\s*)?\\d[\\d,.]*\\s*(?:k|lakhs?|/-)?${MODE_END})[\\s.!]*$`).exec(text.toLowerCase().replace(/ to (?:our |the |my )?(hdfc|sbi|icici|axis|canara|iob|kvb|bank|account)( bank| account)?\s*$/, ' by $1'));
  if (!m) return null;
  const name = m[1]!.replace(/\./g, ' ').trim().split(/\s+/);
  const own = new Set(String(ownName ?? '').toLowerCase().split(/[^a-z0-9]+/));
  if (/\bto\b(?!\s+(our|the)\b)/.test(m[2]!)) return null;
  const who = name.filter((w) => !/^(customer|client|supplier|mr|mrs|ms|sri|thiru)$/.test(w));
  if (!who.length || who.some((w) => own.has(w) || NOT_NAME.has(w) || MODES.has(w) || DAYS.has(w) || MONEY.has(w) || EXPENSE_HEAD_WORDS[w] || THING.test(w) || isOnlyCost(w) || /^(gst|tds|pf|esi|emi|tax|fees?|bill|bills|challan|kadai|recharge|chit|commission|interest|we|i|already)$/.test(w) || GOODS.test(w) || NOISE.has(w) && w.length < 4)) return null;
  return `received ${m[2]!.trim()} from ${who.join(' ')}`;
}

/** The words Books reads again when it chooses the account: in English when they are Tanglish, else exactly as given. */
export function inEnglish(text: string): string {
  const low = text.normalize('NFKC').toLowerCase(), said = tanglishToEnglish(low);
  return said === low || said.startsWith('not yet paid') ? text : said;
}
