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
  ...Object.fromEntries(['repair', 'repairs', 'repairing', 'maintenance', 'servicing'].map((w) => [w, { name: 'Repairs & Maintenance', under: 'Indirect Expenses' }])),
  petrol: { name: 'Fuel', under: 'Indirect Expenses' }, diesel: { name: 'Fuel', under: 'Indirect Expenses' }, fuel: { name: 'Fuel', under: 'Indirect Expenses' },
  ...Object.fromEntries(['tea', 'coffee', 'snacks', 'snack', 'food', 'lunch', 'breakfast', 'dinner', 'biscuit', 'biscuits', 'water'].map((w) => [w, { name: 'Staff Welfare', under: 'Indirect Expenses' }])),
  ...Object.fromEntries(['travel', 'travelling', 'traveling', 'auto', 'taxi', 'cab', 'bus', 'train', 'ticket', 'uber', 'ola', 'rapido', 'toll', 'parking'].map((w) => [w, { name: 'Travelling Expenses', under: 'Indirect Expenses' }])),
}

/** The standard head a line of text names ("Tea 120" → Staff Welfare), or null. Sale / purchase words never count. */
export function expenseHeadOf(text: string | null | undefined): string | null {
  const words = (text ?? '').toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(Boolean);
  for (const w of words) {
    const h = EXPENSE_HEAD_WORDS[w];
    if (h && h.under === 'Indirect Expenses') return h.name;
  }
  return null;
}
