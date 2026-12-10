/** Client Documents: the bookkeeping input types (no imports: safe for the browser). */
/** The bookkeeping inputs, in the order the firm lists them. `other` = readable, but none of these. */
export const DOC_TYPES = [
  { code: 'sales_invoice', label: 'Sales invoice' },
  { code: 'sales_register', label: 'Sales register' },
  { code: 'purchase_bill', label: 'Purchase bill' },
  { code: 'purchase_register', label: 'Purchase register' },
  { code: 'expense_bill', label: 'Expense bill / receipt' },
  { code: 'bank_statement', label: 'Bank statement' },
  { code: 'cash_book', label: 'Cash transaction records' },
  { code: 'debtors_outstanding', label: 'Customer outstanding (debtors)' },
  { code: 'creditors_outstanding', label: 'Supplier outstanding (creditors)' },
  { code: 'customer_payments', label: 'Customer payment records' },
  { code: 'supplier_payments', label: 'Supplier payment records' },
  { code: 'salary', label: 'Salary / payroll records' },
  { code: 'attendance', label: 'Employee attendance' },
  { code: 'fixed_asset_bill', label: 'Fixed asset purchase bill' },
  { code: 'loan', label: 'Loan details' },
  { code: 'gst_return', label: 'GST report (GSTR-1 / 3B)' },
  { code: 'tds', label: 'TDS details' },
  { code: 'tax_challan', label: 'Tax payment challan' },
  { code: 'credit_note', label: 'Credit note' },
  { code: 'debit_note', label: 'Debit note' },
  { code: 'balance_sheet', label: 'Previous year balance sheet' },
  { code: 'trial_balance', label: 'Previous year trial balance' },
  { code: 'opening_balances', label: 'Opening balance details' },
  { code: 'stock', label: 'Stock / inventory records' },
  { code: 'advances', label: 'Advance payment / receipt details' },
  { code: 'gst_2b', label: 'GSTR-2B / 2A (ITC statement)' },
  { code: 'party_statement', label: 'Customer / supplier statement of account' },
  { code: 'sales_order', label: 'Sales order' },
  { code: 'purchase_order', label: 'Purchase order' },
  { code: 'asset_register', label: 'Fixed asset register / depreciation schedule' },
  { code: 'asset_disposal', label: 'Asset sale / disposal note' },
  { code: 'agreement', label: 'Agreement / sanction letter' },
  { code: 'client_clarifications', label: 'Client clarifications / answers' },
  { code: 'other', label: 'Other document' },
] as const;

/**
 * What a document is FOR — decides which step works it, so no document goes down the invoice path by default:
 * post = it is the source of an entry (invoice, bill, note); bank / cash = the money book itself; payment = evidence of
 * a payment, matched to the bank / cash line (an entry only for cash); opening = openings for the books' first day;
 * outstanding = a debtors / creditors list (openings only when dated before the books begin, else reconciled);
 * reconcile = checked against Books, never an entry (registers, GST returns, 2B, TDS, statements of account);
 * tax_payment = a challan, matched to its bank payment; loan = loan papers (schedule, statement) that split EMIs;
 * payroll = salary sheets, employee masters, pay heads, attendance: the existing Payroll (a month's payroll posts one
 * salary voucher; a master only sets up employees / pay heads); schedule = asset register / depreciation / disposal:
 * the asset ledgers in Books (depreciation and sales journals, openings checked); reference = kept with the books as
 * support (orders, agreements): filed, no entry.
 */
export type DocPurpose = 'post' | 'bank' | 'cash' | 'payment' | 'opening' | 'outstanding' | 'reconcile' | 'tax_payment' | 'loan' | 'payroll' | 'schedule' | 'reference';
export const DOC_PURPOSE: Record<string, DocPurpose> = {
  sales_invoice: 'post', purchase_bill: 'post', expense_bill: 'post', fixed_asset_bill: 'post', credit_note: 'post', debit_note: 'post',
  bank_statement: 'bank', cash_book: 'cash',
  customer_payments: 'payment', supplier_payments: 'payment', advances: 'payment',
  trial_balance: 'opening', balance_sheet: 'opening', opening_balances: 'opening',
  debtors_outstanding: 'outstanding', creditors_outstanding: 'outstanding',
  sales_register: 'reconcile', purchase_register: 'reconcile', gst_return: 'reconcile', gst_2b: 'reconcile', tds: 'reconcile', party_statement: 'reconcile',
  tax_challan: 'tax_payment', loan: 'loan',
  sales_order: 'reference', purchase_order: 'reference', asset_register: 'schedule', asset_disposal: 'schedule', agreement: 'reference',
  salary: 'payroll', attendance: 'payroll', stock: 'reference', other: 'reference',
};
export const docPurpose = (code: string | null | undefined): DocPurpose => DOC_PURPOSE[code ?? 'other'] ?? 'reference';
export type DocType = (typeof DOC_TYPES)[number]['code'] | 'zip_folder';
export const DOC_TYPE_CODES = DOC_TYPES.map((t) => t.code) as [DocType, ...DocType[]];
export function docTypeLabel(code: string | null | undefined): string {
  if (code === 'zip_folder') return 'ZIP folder';
  return DOC_TYPES.find((t) => t.code === code)?.label ?? 'Not sorted yet';
}
