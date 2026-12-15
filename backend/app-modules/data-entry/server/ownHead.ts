/**
 * The client's own expense ledger for what a bill says was bought. The shared posting rules know only the common heads,
 * so a broadband or a courier bill lands on Sundry Expenses even when the client keeps an "Internet Charges" ledger.
 * Only a ledger that is already in the client's Books is used, only when exactly one fits, and nothing is created here.
 */
export interface HeadLedger { name: string; under: string }

/** What the bill's words say → what the client's ledger for it is called. `bought`: hardly ever bought to be sold again. */
const SERVICES: { said: RegExp; ledger: RegExp; bought: boolean }[] = [
  { said: /\b(brochures?|flyers?|leaflets?|pamphlets?|banners?|hoardings?|flex|visiting cards?|business cards?|posters?|advertis\w+|campaigns?)\b/, ledger: /\b(campaign|advertis\w+|advertisement|marketing|publicity|promotion)\b/, bought: true },
  { said: /\b(broadband|internet|wi ?fi|leased line|fib(er|re) (net|plan|connection))\b/, ledger: /\b(internet|broadband)\b/, bought: true },
  { said: /\b(post ?paid|mobile (bill|plan|recharge|connection)|telephone|landline|phone bill)\b/, ledger: /\b(telephone|mobile|phone)\b/, bought: true },
  { said: /\b(courier|parcels?|speed ?post|postage)\b/, ledger: /\b(courier|postage)\b/, bought: true },
  { said: /\b(house ?keeping|cleaning service|office cleaning|sanitation|facility management)\b/, ledger: /\b(house ?keeping|cleaning)\b/, bought: true },
  { said: /\b(saas|software|cloud (plan|hosting|subscription)|hosting|(team|pro|business) plan|subscription)\b/, ledger: /\b(software|subscriptions?|hosting)\b/, bought: false },
  { said: /\b(retainer|audit fees?|compliance|consult(ing|ancy|ation)|legal|advocate|professional (fees?|charges|services?)|chartered accountants?)\b/, ledger: /\b(professional|legal|audit|consultancy)\b/, bought: false },
];

const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * `sells`: what the client's own sales bills say it sells — goods it deals in are purchases, not an expense.
 * `purchase`: the bill was read as goods bought, so only things hardly ever resold are moved off Purchases.
 */
export function ownHead(words: string, ledgers: Iterable<HeadLedger>, opts: { sells?: string; purchase?: boolean } = {}): HeadLedger | null {
  const text = plain(words), sells = plain(opts.sells ?? '');
  // The very thing bought is on its own sales bills (a printer who sells brochures): goods for sale.
  const resold = (said: RegExp) => [...text.matchAll(new RegExp(said.source, 'g'))].some((m) => ` ${sells} `.includes(` ${m[0]} `));
  const kinds = SERVICES.filter((k) => k.said.test(text) && (!opts.purchase || (k.bought && !resold(k.said))));
  if (kinds.length !== 1) return null; // nothing said, or two different things on one bill
  const fits = [...ledgers].filter((l) => /expense/i.test(l.under) && !/\b(payable|prepaid|outstanding|advance)\b/.test(plain(l.name)) && kinds[0]!.ledger.test(plain(l.name)));
  return fits.length === 1 ? fits[0]! : null;
}
