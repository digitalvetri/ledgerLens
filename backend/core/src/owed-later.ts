import type { AccountingIntent } from './caption-accounting';
import { EXPENSE_HEAD_WORDS } from './expense-heads';

/**
 * Money still to change hands, said in a typed message: "need to pay 120 to Ram Traders" is owed by the business
 * (payable), "Kumar needs to give 500" or "they need to give" is owed to it (receivable). Nothing has been paid, so no
 * bank or cash moves. Null: not said, or not plain enough to book ("pls pay", "will pay tomorrow", a loan, a tax).
 */
export interface OwedLater {
  side: 'payable' | 'receivable';
  party: string | null;
  /** the words left over: what it is for */
  about: string[];
}

const NEED = "(?:(?:still |also )?(?:need|needs|needed|have|has|got|want|wants|supposed|yet) to|must|should|ought to|(?:is |are )?to be)";
const PAY = '(?:be )?(?:pay|paid|give|given|settle|settled|clear|cleared)';
const GET = '(?:be )?(?:receive|received|collect|collected|get)';
const NAME_STOP = new Set(['for', 'on', 'by', 'in', 'from', 'to', 'as', 'towards', 'against', 'rs', 'inr', 'rupees', 'amt', 'amount', 'and', 'of', 'the', 'at', 'cash', 'bank', 'upi', 'gpay', 'credit', 'today', 'balance', 'pending', 'due', 'money', 'payment', 'bill']);
const SELF = new Set(['i', 'we', 'me', 'us', 'our', 'my', 'company', 'also', 'still', 'and', 'so', 'now', 'today', 'sir', 'then', 'the', 'will']);
const OTHERS = new Set(['they', 'he', 'she', 'customer', 'customers', 'client', 'party', 'buyer', 'them', 'him', 'her']);
const NOISE = new Set([...NAME_STOP, ...SELF, ...OTHERS, 'is', 'are', 'was', 'a', 'an', 'this', 'that', 'it', 'yet', 'later', 'only']);
const title = (ws: string[]) => (ws.length ? ws.map((w) => w[0]!.toUpperCase() + w.slice(1)).join(' ') : null);

export function owedLater(message: string): OwedLater | null {
  const raw = message.toLowerCase().replace(/[’`]/g, "'").replace(/₹/g, ' rs ').replace(/(\d)\s*\/-/g, '$1').replace(/(?<=\d),(?=\d)/g, '');
  if (/\?\s*$|\b(pls|plz|please|kindly|can you|could you|tomorrow|will|shall|if|when|remind|loan|emi|instal+ments?|gst|tds|tax|epf|pf|esi|capital|advance|opening|order|refund|return|quotation)\b/.test(raw)) return null;
  const t = raw.replace(/\b(?:rs\.?|inr)\s*(?=\d)/g, ' ').replace(/\d+(?:\.\d+)?\s*(?:k|lakhs?|lacs?|rs|rupees|inr)?(?![a-z0-9])/g, ' # ').replace(/[^a-z#'\s]/g, ' ').replace(/\s+/g, ' ').trim();
  if ((t.match(/#/g) ?? []).length !== 1) return null;
  if (/\b(paid|sent|gave|received|recd|got|transferred|bought|purchased|sold) /.test(t.replace(new RegExp(`\\b${NEED} (?:${PAY}|${GET})\\b`, 'g'), ' ').replace(/\bgot to\b/g, ' '))) return null;
  // "I owe Ravi 500", "Kumar owes me 500".
  const owe = /^(.*?)\b(owe|owes)\b(.*)$/.exec(t);
  const need = owe ? null : new RegExp(`^(.*?)(?:\\b${NEED}|^to) (${PAY}|${GET})\\b(.*)$`).exec(t);
  const m = owe ?? need;
  if (!m) return null;
  const before = m[1]!.trim().split(' ').filter((w) => w && w !== '#'), after = m[3]!.trim().split(' ').filter(Boolean);
  const gets = !owe && new RegExp(`^${GET}$`).test(m[2]!);
  const isCost = (w: string) => !!EXPENSE_HEAD_WORDS[w] || GOODS.has(w);

  // Who the sentence is about: the business itself, or somebody else.
  const subject = before.filter((w) => !SELF.has(w));
  const other = subject.length > 0 && !/^(to|for|from)$/.test(subject[0]!) && !subject.some((w) => isCost(w) || /^(bill|amount|amt|balance|payment|pending)$/.test(w));
  /** the name after "to" / "from", or straight after the verb */
  const named = (ws: string[], prep: string[]): string[] => {
    const at = ws.findIndex((w, i) => prep.includes(w) && ws[i + 1] !== undefined);
    const take = (from: number) => {
      const out: string[] = [];
      for (let i = from; i < ws.length && out.length < 4; i++) {
        const w = ws[i]!;
        if (w === '#' && !out.length) continue;
        if (w === '#' || NAME_STOP.has(w) || SELF.has(w) || OTHERS.has(w) || isCost(w)) break;
        out.push(w);
      }
      return out;
    };
    return at >= 0 ? take(at + 1) : take(0);
  };
  const about = (party: string[]) => [...before, ...after].filter((w) => w !== '#' && !NOISE.has(w) && !party.includes(w));

  if (other) {
    // Somebody else has to pay: us, unless the words say another person.
    if (gets) return null;
    const to = named(after.includes('to') ? after : [], ['to']);
    if (to.length) return null;
    const party = subject.some((w) => OTHERS.has(w)) ? [] : subject.slice(0, 4);
    return { side: 'receivable', party: title(party), about: about([...party, ...subject]) };
  }
  const lead = named(before.some((w) => ['to', 'from'].includes(w)) ? before : [], ['to', 'from']);
  const party = lead.length ? lead : named(after, gets ? ['from'] : ['to']);
  return { side: gets ? 'receivable' : 'payable', party: title(party), about: about(party) };
}

/** Nouns that only say goods were bought or sold. */
export const GOODS = new Set(['goods', 'material', 'materials', 'stock', 'raw', 'items', 'products', 'purchase', 'purchases', 'sale', 'sales']);

const SUSPENSE = { name: 'Suspense A/c', under: 'Current Liabilities', match: '^suspense' };
/**
 * What such a message is in the books: goods are a purchase / sale on credit, a cost is that cost and what is owed for
 * it, and when nobody says what it is for the other side waits in Suspense, never in profit or loss.
 */
export function owedIntent(o: OwedLater): AccountingIntent {
  const pay = o.side === 'payable';
  if (o.about.some((w) => GOODS.has(w)) && o.about.every((w) => GOODS.has(w))) return { kind: pay ? 'purchase' : 'sale', sure: true, needsParty: true, owed: o.side };
  const cost = o.about.map((w) => EXPENSE_HEAD_WORDS[w]).find((h) => !!h);
  const person = { name: '{party}', under: pay ? 'Sundry Creditors' : 'Sundry Debtors', party: true };
  if (pay) {
    const owedTo = !o.party && cost ? { name: `${cost.name} Payable`, under: 'Sundry Creditors' } : person;
    return { kind: 'journal', sure: true, ...(owedTo === person ? { needsParty: true } : {}), owed: o.side, journal: { dr: cost ?? SUSPENSE, cr: owedTo } };
  }
  const earned = o.about.find((w) => /^(rent|commission|interest)$/.test(w));
  return { kind: 'journal', sure: true, needsParty: true, owed: o.side, journal: { dr: person, cr: earned ? { name: `${earned[0]!.toUpperCase()}${earned.slice(1)} Received`, under: 'Indirect Incomes' } : SUSPENSE } };
}
