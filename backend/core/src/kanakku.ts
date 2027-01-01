/**
 * Kanakku (the CRM) → Capnero: what its records look like, and what each one is in the Ledger. Pure: no database, no
 * network. The shapes follow the shared connection rules; fields and record types not known here are left out.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';

const paise = z.number().int().safe();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const text = z.string().nullish().transform((s) => s?.replace(/\s+/g, ' ').trim() || null);
const id = z.string().min(1).max(200);

const customer = z.object({ id, name: text, company: text, phone: text, gstin: text, state: text });
const line = z.object({ description: text, hsn: text, taxablePaise: paise });
const money = { taxablePaise: paise, cgstPaise: paise, sgstPaise: paise, igstPaise: paise, roundOffPaise: paise, totalPaise: paise.nonnegative() };
const doc = { id, status: z.enum(['issued', 'cancelled']), number: z.string().min(1).max(100), date: day, customer, gstApplied: z.boolean(), interState: z.boolean(), ...money, lines: z.array(line).default([]) };

const SHAPES = {
  invoice: z.object({ type: z.literal('invoice'), ...doc, paidWithoutRecord: z.boolean().default(false) }),
  credit_note: z.object({ type: z.literal('credit_note'), ...doc, against: z.object({ id, number: z.string() }).nullish().transform((a) => a ?? null), reason: text }),
  payment: z.object({
    type: z.literal('payment'), id, date: day, amountPaise: paise.positive(), method: z.string(), reference: text, note: text, receiptNumber: text, customer,
    document: z.object({ type: z.string(), id, number: z.string(), status: z.string() }),
  }),
  expense: z.object({ type: z.literal('expense'), id, date: day, amountPaise: paise.positive(), gstPaise: paise.nonnegative().default(0), category: z.string(), categoryName: text, paidTo: text, method: z.string(), note: text, billFileId: text }),
  file: z.object({ type: z.literal('file'), id, sentAt: z.iso.datetime(), name: text, mime: z.string(), size: z.number().nonnegative(), sha256: z.string(), caption: text, madeRecords: z.array(z.object({ type: z.string(), id })).default([]) }),
  deleted: z.object({ type: z.literal('deleted'), id, of: z.object({ type: z.string(), id }) }),
} as const;
export type KanakkuType = keyof typeof SHAPES;
export type KanakkuRecord = { [K in KanakkuType]: z.infer<(typeof SHAPES)[K]> }[KanakkuType];
export type KanakkuInvoice = z.infer<typeof SHAPES.invoice>;
export type KanakkuNote = z.infer<typeof SHAPES.credit_note>;
export type KanakkuPayment = z.infer<typeof SHAPES.payment>;
export type KanakkuExpense = z.infer<typeof SHAPES.expense>;
export type KanakkuFile = z.infer<typeof SHAPES.file>;

export type ParsedKanakku = { record: KanakkuRecord } | { unknown: true } | { bad: { type: string; id: string } };
/** One record as sent: read, of a type not known here (left out), or known but not readable (told to the user). */
export function parseKanakku(raw: unknown): ParsedKanakku {
  const r = raw as { type?: unknown; id?: unknown } | null;
  const type = typeof r?.type === 'string' ? r.type : '';
  if (!Object.hasOwn(SHAPES, type)) return { unknown: true };
  const p = SHAPES[type as KanakkuType].safeParse(raw);
  if (!p.success) return { bad: { type, id: typeof r?.id === 'string' && r.id ? r.id.slice(0, 200) : 'unknown' } };
  const v = p.data as KanakkuRecord;
  // The figures of an invoice always add up; one that does not was not read right, and is never booked.
  if ((v.type === 'invoice' || v.type === 'credit_note') && v.taxablePaise + v.cgstPaise + v.sgstPaise + v.igstPaise + v.roundOffPaise !== v.totalPaise) return { bad: { type, id: v.id } };
  return { record: v };
}

const sorted = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, sorted(x)])) : v;
/** The same record sent again has the same hash: only what is read here counts, so a field added later changes nothing. */
export const kanakkuHash = (r: KanakkuRecord): string => createHash('sha256').update(JSON.stringify(sorted(r))).digest('hex');

export type KanakkuPayMode = 'cash' | 'upi' | 'card' | 'bank_transfer' | 'cheque' | 'unknown';
const MODES: Record<string, KanakkuPayMode> = { cash: 'cash', cheque: 'cheque', card: 'card', upi: 'upi', gpay: 'upi', phonepe: 'upi', paytm: 'upi', neft: 'bank_transfer', imps: 'bank_transfer', rtgs: 'bank_transfer' };
export const kanakkuPayMode = (method: string): KanakkuPayMode => (Object.hasOwn(MODES, method) ? MODES[method]! : 'unknown');

/** Noon in India: the day stays the same wherever it is read. */
export const kanakkuDate = (d: string): Date => new Date(`${d}T12:00:00+05:30`);
/** 1 April of the financial year this moment is in (India time). */
export function kanakkuYearStart(now: Date): string {
  const [y, m] = new Date(now.getTime() + 330 * 60_000).toISOString().split('-').map(Number) as [number, number];
  return `${m >= 4 ? y : y - 1}-04-01`;
}
export const customerName = (c: { name: string | null; company: string | null }): string | null => c.company ?? c.name;

/** One Ledger entry as Kanakku's record says it. Which bank it went through is decided where the accounts are known. */
export interface KanakkuEntry {
  amountPaise: number;
  txnAt: Date;
  direction: 'inflow' | 'outflow';
  partyName: string | null;
  billKind: 'sale' | 'sale_return' | 'expense' | null;
  billNo: string | null;
  billTax: { partyGstin: string | null; taxablePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number; roundOffPaise?: number; originalBillNo?: string; hsn?: { hsn: string; taxablePaise: number }[] } | null;
  category: 'customer' | 'customer_advance' | null;
  payMode: KanakkuPayMode;
  utr: string | null;
  upiTxnId: string | null;
  chequeNo: string | null;
  narration: string;
  remarks: string | null;
  /** what an expense was for: its ledger in Books is named from this */
  purpose: string | null;
  /** goods bought, or a loan instalment: the usual rules for a typed message decide the accounts from these words */
  words: string | null;
}
const join = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join(' · ');
const NO_MONEY = { payMode: 'unknown' as const, utr: null, upiTxnId: null, chequeNo: null, purpose: null, words: null };

function reference(method: string, ref: string | null) {
  const r = ref?.replace(/\s+/g, '') ?? '';
  const mode = kanakkuPayMode(method);
  const utr = mode !== 'cash' && /^\d{12}$/.test(r) ? r : null;
  return {
    utr,
    // A NEFT / RTGS number: the bank prints the same one on its statement.
    upiTxnId: !utr && mode === 'bank_transfer' && /^[A-Za-z0-9]{10,30}$/.test(r) ? r.toUpperCase() : null,
    chequeNo: mode === 'cheque' && /^\d{6}$/.test(r) ? r : null,
    left: utr ? null : ref,
  };
}

function hsnOf(lines: { hsn: string | null; taxablePaise: number }[]) {
  const by = new Map<string, number>();
  for (const l of lines) if (l.hsn) by.set(l.hsn, (by.get(l.hsn) ?? 0) + l.taxablePaise);
  return by.size ? { hsn: [...by].map(([hsn, taxablePaise]) => ({ hsn, taxablePaise })) } : {};
}

export function documentEntry(r: KanakkuInvoice | KanakkuNote): KanakkuEntry {
  const note = r.type === 'credit_note';
  return {
    ...NO_MONEY,
    amountPaise: r.totalPaise, txnAt: kanakkuDate(r.date), direction: note ? 'outflow' : 'inflow', partyName: customerName(r.customer),
    billKind: note ? 'sale_return' : 'sale', billNo: r.number, category: null,
    billTax: {
      partyGstin: r.customer.gstin?.toUpperCase() ?? null, taxablePaise: r.taxablePaise, cgstPaise: r.cgstPaise, sgstPaise: r.sgstPaise, igstPaise: r.igstPaise,
      ...(r.roundOffPaise ? { roundOffPaise: r.roundOffPaise } : {}), ...(note && r.against ? { originalBillNo: r.against.number } : {}), ...hsnOf(r.lines),
    },
    narration: join(note ? 'Credit note' : r.gstApplied ? 'Invoice' : 'Bill of supply', r.lines.flatMap((l) => l.description ?? []).slice(0, 3).join(', ').slice(0, 200)),
    remarks: note ? r.reason : null,
  };
}

/** Money on an invoice settles that invoice; on a quotation or a cancelled invoice it is the customer's advance. */
export const isAdvance = (r: KanakkuPayment) => r.document.type !== 'invoice' || r.document.status === 'cancelled';
export function paymentEntry(r: KanakkuPayment): KanakkuEntry {
  const advance = isAdvance(r), ref = reference(r.method, r.reference), who = customerName(r.customer);
  return {
    amountPaise: r.amountPaise, txnAt: kanakkuDate(r.date), direction: 'inflow', partyName: who,
    billKind: null, billTax: null, billNo: advance ? null : r.document.number, category: advance ? 'customer_advance' : 'customer',
    payMode: kanakkuPayMode(r.method), utr: ref.utr, upiTxnId: ref.upiTxnId, chequeNo: ref.chequeNo, purpose: null, words: null,
    // (The words stay plain: the note is kept in the remarks, so it never decides an account.)
    narration: join(advance ? 'Advance received' : `Received for invoice ${r.document.number}`, `Kanakku receipt ${r.receiptNumber ?? r.id}`),
    remarks: join(ref.left ? `Reference ${ref.left}` : null, r.note) || null,
  };
}

/** Category keys whose English name alone would open an odd ledger. */
const PURPOSE: Record<string, string> = { fuel: 'petrol', phone_internet: 'internet', wages: 'labour', office: 'stationery', bank: 'bank charges', taxes: 'rates and taxes', medical: 'medical expenses' };
export function expenseEntry(r: KanakkuExpense): KanakkuEntry {
  const ref = reference(r.method, null);
  const goods = r.category === 'materials', loan = r.category === 'bank' && /\b(emi|loan|instal?lment)\b/i.test(r.note ?? '');
  const from = r.paidTo ? (loan ? ` to ${r.paidTo}` : ` from ${r.paidTo}`) : '';
  const words = goods ? `Purchased ${r.note ?? 'materials and stock'}${from}` : loan ? `${r.note}${from}` : null;
  const tag = `Kanakku expense ${r.id}`;
  return {
    amountPaise: r.amountPaise, txnAt: kanakkuDate(r.date), direction: 'outflow', partyName: r.paidTo,
    billKind: words ? null : 'expense', billNo: null, category: null, billTax: null,
    payMode: kanakkuPayMode(r.method), utr: ref.utr, upiTxnId: ref.upiTxnId, chequeNo: ref.chequeNo,
    narration: words ? tag : join(r.categoryName ?? r.category, r.paidTo, r.note, tag),
    // GST on it is part of the cost: Kanakku has no supplier GSTIN, so no input credit is taken by itself.
    remarks: r.gstPaise ? `GST ₹${(r.gstPaise / 100).toFixed(2)} included` : null,
    purpose: words ? null : r.category === 'other' ? r.note : PURPOSE[r.category] ?? r.categoryName ?? r.category,
    words,
  };
}

const business = z.object({ id: z.string().min(1), name: z.string(), gstin: z.string().nullish().transform((s) => s?.trim().toUpperCase() || null), whatsappConnected: z.boolean().default(false) });
export type KanakkuBusiness = z.infer<typeof business>;
/** The answers of Kanakku's three addresses, besides a file's bytes. */
export const KANAKKU_ANSWERS = {
  business,
  page: z.object({ records: z.array(z.unknown()), nextCursor: z.string().min(1), hasMore: z.boolean() }),
  token: z.object({ access_token: z.string().min(1), business }),
};
