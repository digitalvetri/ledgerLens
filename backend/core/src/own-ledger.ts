/**
 * The app posts to a small set of standard heads ("Bank Interest", "Electricity"). When the client's own books already
 * keep a ledger for that head under another usual name ("Interest Received", "Electricity Charges"), that ledger is used
 * instead of making a second one. An exact name always wins, the ledger must sit on the same side (income / expense),
 * and two candidates are never chosen between.
 */
export interface Head { name: string; under: string }

const SAME: Record<string, RegExp> = {
  'bank interest': /^(interest (received|income|earned)|interest on (savings|sweep|fixed)? ?(bank )?(deposits?|account)|(savings )?bank interest received)$/,
  'interest paid': /^(bank interest paid|interest expenses?|interest (charges )?paid)$/,
  'interest on loan': /^(interest (paid )?on (term |bank |business |secured |unsecured )?loans?|(term |bank )?loan interest)$/,
  'loan processing charges': /^(loan )?processing (charges?|fees?)$/,
  'loss on sale of assets': /^loss on (sale|disposal) of (fixed )?assets?$/,
  'sales returns': /^(sales? returns?|returns? inwards?)$/,
  'purchase returns': /^(purchases? returns?|returns? outwards?)$/,
  'profit on sale of assets': /^(profit|gain) on (sale|disposal) of (fixed )?assets?$/,
};
const norm = (s: string) => s.toLowerCase().replace(/\ba\/?c\b|\baccount\b/g, ' ').replace(/[^a-z0-9&]+/g, ' ').trim();
const side = (under: string) => (/income|sales/i.test(under) ? 'income' : /expense|purchase/i.test(under) ? 'expense' : under.toLowerCase());
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function ownLedger(head: Head, ledgers: Iterable<Head> | undefined): Head {
  const all = [...(ledgers ?? [])];
  // Books already have the standard name: nothing changes (vouchers posted earlier stay as they are).
  if (all.some((l) => l.name.toLowerCase() === head.name.toLowerCase())) return head;
  const want = norm(head.name);
  // The head's own words, at most with "Office" before and "Charges / Expenses / Paid" after.
  const re = SAME[want] ?? new RegExp(`^(office )?${escape(want)}( (charges?|expenses?|bills?|paid))*$`);
  const hits = all.filter((l) => side(l.under) === side(head.under) && re.test(norm(l.name)));
  return hits.length === 1 ? hits[0]! : head;
}
