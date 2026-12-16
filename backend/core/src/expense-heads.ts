/**
 * Words that name a standard ledger (several spellings → one ledger): "tea" → Staff Welfare, "petrol" → Fuel. Used by
 * the Books builder for captions / bill descriptions, and by the bill reader to split a handwritten expense note's lines
 * by head.
 */
export const EXPENSE_HEAD_WORDS: Readonly<Record<string, { name: string; under: string }>> = {
  sale: { name: 'Sales', under: 'Sales Accounts' }, sales: { name: 'Sales', under: 'Sales Accounts' }, sold: { name: 'Sales', under: 'Sales Accounts' },
  purchase: { name: 'Purchases', under: 'Purchase Accounts' }, purchases: { name: 'Purchases', under: 'Purchase Accounts' }, bought: { name: 'Purchases', under: 'Purchase Accounts' },
  salary: { name: 'Salary', under: 'Indirect Expenses' }, salaries: { name: 'Salary', under: 'Indirect Expenses' }, wages: { name: 'Salary', under: 'Indirect Expenses' },
  eb: { name: 'Electricity', under: 'Indirect Expenses' }, tneb: { name: 'Electricity', under: 'Indirect Expenses' }, electricity: { name: 'Electricity', under: 'Indirect Expenses' },
  rent: { name: 'Rent', under: 'Indirect Expenses' },
  ...Object.fromEntries(['labour', 'labor', 'coolie', 'cooly', 'kooli'].map((w) => [w, { name: 'Labour Charges', under: 'Indirect Expenses' }])),
  ...Object.fromEntries(['repair', 'repairs', 'repairing', 'maintenance', 'servicing'].map((w) => [w, { name: 'Repairs & Maintenance', under: 'Indirect Expenses' }])),
  petrol: { name: 'Fuel', under: 'Indirect Expenses' }, diesel: { name: 'Fuel', under: 'Indirect Expenses' }, fuel: { name: 'Fuel', under: 'Indirect Expenses' },
  ...Object.fromEntries(['tea', 'coffee', 'snacks', 'snack', 'food', 'lunch', 'breakfast', 'dinner', 'biscuit', 'biscuits', 'water'].map((w) => [w, { name: 'Staff Welfare', under: 'Indirect Expenses' }])),
  ...Object.fromEntries(['travel', 'travelling', 'traveling', 'auto', 'taxi', 'cab', 'bus', 'train', 'ticket', 'uber', 'ola', 'rapido', 'toll', 'parking'].map((w) => [w, { name: 'Travelling Expenses', under: 'Indirect Expenses' }])),
}

/**
 * More expense words, used only to name the ledger from what a message says the money was for. They are also common
 * in business names ("Star Insurance"), so the readers that look for a name do not treat them as expense words.
 */
export const MORE_HEAD_WORDS: Readonly<Record<string, { name: string; under: string }>> = {
  insurance: { name: 'Insurance', under: 'Indirect Expenses' },
  ...Object.fromEntries(['internet', 'broadband', 'wifi'].map((w) => [w, { name: 'Internet Charges', under: 'Indirect Expenses' }])),
  ...Object.fromEntries(['advertisement', 'advertisements', 'advertising', 'ads', 'ad'].map((w) => [w, { name: 'Advertisement', under: 'Indirect Expenses' }])),
  ...Object.fromEntries(['stationery', 'toner', 'cartridge', 'photocopy', 'xerox'].map((w) => [w, { name: 'Printing & Stationery', under: 'Indirect Expenses' }])),
  courier: { name: 'Courier', under: 'Indirect Expenses' },
  ...Object.fromEntries(['transport', 'transportation', 'freight'].map((w) => [w, { name: 'Transport Charges', under: 'Indirect Expenses' }])),
};

/** The standard head a line of text names ("Tea 120" → Staff Welfare), or null. Sale / purchase words never count. */
export function expenseHeadOf(text: string | null | undefined): string | null {
  const words = (text ?? '').toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(Boolean);
  for (const w of words) {
    const h = EXPENSE_HEAD_WORDS[w];
    if (h && h.under === 'Indirect Expenses') return h.name;
  }
  return null;
}

const VEHICLES = /\b(tempo|lorry|truck|van|mini ?truck|tata ace)\b/;
/** The expense named by MORE_HEAD_WORDS, or a goods vehicle hired ("lorry", "tempo hire"); not its loan, tax or repair. */
export function moreHeadOf(words: readonly string[]): { name: string; under: string } | null {
  const w = words.find((x) => MORE_HEAD_WORDS[x]);
  // "courier charges" and "courier" keep the names Books already gives them.
  if (w === 'courier' && words.some((x) => /^charges?$/.test(x))) return { name: 'Courier Charges', under: 'Indirect Expenses' };
  if (w) return MORE_HEAD_WORDS[w]!;
  const t = words.join(' ');
  if (!VEHICLES.test(t) || /\b(emi|loan|tax|permit|fc|tyres?|spares?|parts?|wash(ing)?|purchased?|bought|new|advance)\b/.test(t)) return null;
  return /\b(hire|hired|rent(al)?|load(ing)?|unload(ing)?|trips?|charges?|shifting|delivery)\b/.test(t) || words.length <= 2 ? { name: 'Transport Charges', under: 'Indirect Expenses' } : null;
}

/** A bill whose caption says office supplies ("printer toner") is an expense, not goods to sell, unless the client deals in them. */
export function isOfficeSupply(caption: string | null | undefined, clientName: string | null | undefined): boolean {
  return /\b(stationery|toner|cartridge|photocopy|xerox)\b/i.test(caption ?? '') && !/station|comput|print|xerox|toner|office|system|infotech/i.test(clientName ?? '');
}
