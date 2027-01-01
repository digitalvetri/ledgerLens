/**
 * Client Documents → Ledger entries: one transcribed invoice / note → the entry it becomes. Pure and deterministic:
 * the AI only transcribes (invoice-extractor.ts); which side the client is on, the voucher kind, the GST split and
 * the checks are decided here by fixed rules.
 */
import type { DocType } from './document-types';
import { businessNameMatches, clientNameMatches } from './extraction/bill';
import { invoiceDate, type InvoiceRaw } from './invoice-rows';
import { parseInrToPaise } from './money';
import { CASH_LIMIT_PAISE, FLAGS, FLAG_META, type FlagCode } from './validate';
import { isCashParty, payModeFromText, saysCredit, saysPaid } from './pay-mode';
import { expenseHeadOf } from './expense-heads';
import type { BillPayMode } from './extraction/schema';

/** Document types that are worked into Ledger entries (one per invoice / note on the file). */
export const ENTRY_DOC_TYPES: ReadonlySet<DocType> = new Set<DocType>(['sales_invoice', 'purchase_bill', 'expense_bill', 'fixed_asset_bill', 'credit_note', 'debit_note']);

export type EntryKind = 'sale' | 'purchase' | 'sale_return' | 'purchase_return' | 'expense';

export interface DocumentEntry {
  kind: EntryKind;
  /** money side of the Ledger entry: sale / purchase return → inflow; purchase / expense / sale return → outflow */
  direction: 'inflow' | 'outflow';
  partyName: string | null;
  partyGstin: string | null;
  billNo: string | null;
  /** invoice date at noon IST, or null if not printed / unreadable */
  txnAt: Date | null;
  amountPaise: number | null;
  taxablePaise: number | null;
  cgstPaise: number | null;
  sgstPaise: number | null;
  igstPaise: number | null;
  /** compensation cess, kept on its own ledger (input credit) */
  cessPaise: number | null;
  /** the round-off the bill prints, when it is more than a rupee and exactly closes the total (else null) */
  roundOffPaise: number | null;
  /** a sale's taxed value per HSN / SAC code, as the invoice prints them (GSTR-1 table 12); null when they do not say */
  hsn: { hsn: string; taxablePaise: number }[] | null;
  asset: boolean;
  /** a credit / debit note: the original invoice it adjusts, as printed (settled against it bill-wise) */
  originalBillNo: string | null;
  /** a purchase whose invoice prints that GST is payable on reverse charge */
  reverseCharge: boolean;
  /**
   * The bill is a tax invoice made out to the client: it prints the client's own GSTIN as the buyer and the supplier's
   * GSTIN. Only then can the GST on an expense bill be taken as input credit (never assumed from the amounts alone).
   */
  itcEvidence: boolean;
  /** where each key value came from (printed / inferred) */
  sources: Partial<Record<'amount' | 'date' | 'tax' | 'party' | 'payMode', 'printed' | 'computed' | 'inferred'>>;
  description: string;
  /** how the bill says it was paid (cash / UPI / card / bank / cheque), or null when it does not say, or says credit */
  payMode: BillPayMode | null;
  /** written by hand: always waits in Review, however complete it looks */
  handwritten: boolean;
  flags: FlagCode[];
}

const GSTIN = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

/** GST state codes (first two digits of a GSTIN) by the names a place of supply prints. */
const STATES: [string, RegExp][] = [
  ['01', /jammu|kashmir/], ['02', /himachal/], ['03', /punjab/], ['04', /chandigarh/], ['05', /uttarakhand|uttaranchal/], ['06', /haryana/],
  ['07', /delhi/], ['08', /rajasthan/], ['09', /uttar pradesh|\bup\b/], ['10', /bihar/], ['11', /sikkim/], ['12', /arunachal/], ['13', /nagaland/],
  ['14', /manipur/], ['15', /mizoram/], ['16', /tripura/], ['17', /meghalaya/], ['18', /assam/], ['19', /west bengal/], ['20', /jharkhand/],
  ['21', /odisha|orissa/], ['22', /chhattisgarh/], ['23', /madhya pradesh/], ['24', /gujarat/], ['26', /dadra|daman|diu/], ['27', /maharashtra/],
  ['29', /karnataka/], ['30', /\bgoa\b/], ['31', /lakshadweep/], ['32', /kerala/], ['33', /tamil ?nadu/], ['34', /puducherry|pondicherry/],
  ['35', /andaman/], ['36', /telangana/], ['37', /andhra/], ['38', /ladakh/],
];
/** "33-Tamil Nadu", "Tamil Nadu (33)", "KARNATAKA" → its state code; null when it cannot be told. */
export function stateCode(pos: string | null | undefined): string | null {
  const t = (pos ?? '').toLowerCase();
  const n = t.match(/\b(0[1-9]|[1-3]\d)\b/)?.[1];
  if (n && Number(n) <= 38) return n;
  return STATES.find(([, re]) => re.test(t))?.[0] ?? null;
}
const gstinOf = (v: string) => v.replace(/\s/g, '').toUpperCase();
const paise = (v: string) => (v.trim() ? parseInrToPaise(v) : null);

/** Which side of the invoice the client is on, from its GSTIN (sure) or its name; null when neither or both match. */
export function clientSide(raw: InvoiceRaw, client: { name: string; gstin?: string | null }): 'seller' | 'buyer' | null {
  const g = client.gstin ? gstinOf(client.gstin) : '';
  if (g) {
    if (gstinOf(raw.seller_gstin) === g) return 'seller';
    if (gstinOf(raw.buyer_gstin) === g) return 'buyer';
  }
  const seller = clientNameMatches(raw.seller_name, client.name);
  const buyer = clientNameMatches(raw.buyer_name, client.name);
  if (seller !== buyer) return seller ? 'seller' : 'buyer';
  return null;
}

/**
 * A service code (SAC, 99…) on a bill to the client: insurance, rent, internet, advertising… is an expense, not goods
 * bought to sell. Construction, job work and freight (9954, 9965, 9967, 9988) can be part of the goods' cost: left as sorted.
 */
const isOverheadService = (hsn: string | null | undefined): boolean => {
  const codes = (hsn ?? '').match(/\d{4,8}/g) ?? [];
  return codes.length > 0 && codes.every((c) => /^99/.test(c) && !/^99(54|65|67|88)/.test(c));
};

/**
 * The entry one invoice / note makes. `docType` is the document's type (person-confirmed or sorted); it decides only
 * when the invoice itself does not show which side the client is on, and then the entry is flagged for Review.
 */
/** Fields an entry cannot be posted without: if one of these is illegible, a clearer copy is asked for. */
export const CRITICAL_PARTS = new Set(['total', 'date', 'invoice_no', 'party', 'gstin', 'taxable_value', 'tax']);

export function documentEntry(
  raw: InvoiceRaw,
  docType: DocType,
  client: { name: string; gstin?: string | null },
  opts: {
    receivedAt?: Date | null;
    /** What the Ledger already knows the note's party to be (has sales to it / bills from it); null when unknown. */
    partyRole?: (name: string) => 'customer' | 'supplier' | null;
  } = {},
): DocumentEntry {
  const flags = new Set<FlagCode>();
  const hand = raw.handwritten === true;
  const isNote = raw.is_credit_or_debit_note || docType === 'credit_note' || docType === 'debit_note';
  // A handwritten slip that names nobody at all has no side to be unclear about: the document's type decides.
  const namesNobody = !raw.seller_name.trim() && !raw.buyer_name.trim() && !raw.seller_gstin.trim() && !raw.buyer_gstin.trim();
  let side = clientSide(raw, client);
  if (!side) {
    // Not shown on the invoice: the document's type says it (a sales invoice / note is issued by the client).
    side = docType === 'sales_invoice' || docType === 'credit_note' || docType === 'debit_note' ? 'seller' : 'buyer';
    if (docType !== 'expense_bill' && !(hand && namesNobody)) flags.add(FLAGS.INVOICE_SIDE_UNCLEAR);
  }
  // A credit note issued by the client = goods back from a customer; received from a supplier = goods back to them.
  const noteType: 'credit' | 'debit' = docType === 'debit_note' ? 'debit' : 'credit';
  let kind: EntryKind;
  if (isNote) kind = (side === 'seller') === (noteType === 'credit') ? 'sale_return' : 'purchase_return';
  else if ((docType === 'expense_bill' || (docType === 'purchase_bill' && isOverheadService(raw.hsn))) && side === 'buyer') kind = 'expense';
  else kind = side === 'seller' ? 'sale' : 'purchase';
  // A debit note means a return or an extra charge, and only its own words say which: a return is booked as one; an
  // extra charge billed to the client is a supplementary purchase; anything else is asked, never assumed.
  if (isNote && noteType === 'debit') {
    const why = (raw.note_reason ?? '').toLowerCase();
    const isReturn = /\b(return(ed|s)?|sent back|rejected|rejection|damaged?|defective|faulty|broken|not working|dead on arrival|doa|wrong (item|goods|model)|short(age| supply| supplied)?)\b/.test(why);
    const isCharge = /\b(rate dif+e?r[ea]nce|price (increase|dif+e?r[ea]nce)|dif+e?r[ea]nce in (rate|price)|additional|extra|interest|freight|charges?|short (billed|charged)|under ?billed|escalation)\b/.test(why);
    // Who the note is with decides it (a debit note raises what the other side owes the issuer): the client's own
    // note to a customer is an extra charge (a supplementary sale); to a supplier, goods back or a lower price (a
    // purchase return); a supplier's note to the client is an extra charge on a purchase.
    const counterparty = (side === 'seller' ? raw.buyer_name : raw.seller_name).trim();
    const role = counterparty ? opts.partyRole?.(counterparty) ?? null : null;
    if (side === 'seller' && role === 'customer') kind = 'sale';
    else if (side === 'seller' && role === 'supplier') kind = 'purchase_return';
    else if (side === 'buyer' && role === 'supplier' && !isReturn) kind = 'purchase';
    // Not known from the Ledger: only the note's own words decide; anything else is asked, never assumed.
    else if (isCharge && !isReturn && side === 'buyer') kind = 'purchase';
    else if (!(isReturn && !isCharge)) flags.add(FLAGS.NOTE_MEANING_UNCLEAR);
  }

  const partyName = (side === 'seller' ? raw.buyer_name : raw.seller_name).trim() || null;
  const partyGstin = gstinOf(side === 'seller' ? raw.buyer_gstin : raw.seller_gstin) || null;
  // A note may print its figures as minus amounts: the kind (return) already carries the direction.
  const mag = (v: number | null) => (v != null && isNote ? Math.abs(v) : v);
  const total = mag(paise(raw.total));
  const taxable = mag(paise(raw.taxable_value));
  const cgst = mag(paise(raw.cgst)) ?? 0, sgst = mag(paise(raw.sgst)) ?? 0, igst = mag(paise(raw.igst)) ?? 0, cess = mag(paise(raw.cess)) ?? 0;
  const ro = paise(raw.round_off) ?? 0;
  const date = invoiceDate(raw.invoice_date);
  // How it was paid: what it prints; a "Cash Sale" party; and for a handwritten slip, cash when it says "Paid" without
  // a mode, or names no party / is an expense (handed over after paying on the spot) and says nothing about credit. A
  // slip that names a shop and says nothing stays on the shop until a payment settles it.
  const printed = payModeFromText(raw.payment_printed) ?? (isCashParty(partyName) ? 'cash' : null);
  const handCash = hand && (saysPaid(raw.payment_printed) || ((kind === 'expense' || !partyName) && !saysCredit(raw.payment_printed)));
  const payMode: BillPayMode | null = printed ?? (handCash ? 'cash' : null);
  // A handwritten slip with no date: the day it was received, marked (it waits in Review anyway).
  const receivedAt = hand && !date && opts.receivedAt ? opts.receivedAt : null;

  if (hand) flags.add(FLAGS.HANDWRITTEN);
  // Printed but partly illegible (blur, cut off): only the unreadable fields are asked for again (Recheck).
  if (!hand && (raw.unreadable ?? []).some((f) => CRITICAL_PARTS.has(f))) flags.add(FLAGS.UNREADABLE_PART);
  if (total == null || total <= 0) flags.add(FLAGS.BILL_TOTAL_MISSING);
  if (!date) flags.add(FLAGS.DATE_MISSING);
  // A printed document with no date is held for correction with that exact issue (never dated by when it arrived);
  // only a handwritten slip, which goes to Review anyway, falls back to the day it was received.
  if (!date && !receivedAt) flags.add(FLAGS.INVOICE_DATE_MISSING);
  // A handwritten slip often has no number; repeats are caught by the photo and by total + day (worker).
  if (!raw.invoice_no.trim() && kind !== 'expense' && !hand) flags.add(FLAGS.INVOICE_NO_MISSING);
  // No party is fine when the money moved in cash on the spot; on credit, someone must be named.
  if (!partyName && kind !== 'expense' && payMode !== 'cash') flags.add(FLAGS.PARTY_MISSING);
  // A grand total the reader could not see is never posted as if printed: Recheck asks for it.
  // The reader says the total is not printed (missing, cut off, covered): never a verified amount. (Readings made
  // before this field existed do not carry it; their total was read from the document.)
  if (!hand && raw.total_printed === false) flags.add(FLAGS.BILL_TOTAL_MISSING);
  const discount = Math.abs(paise(raw.discount ?? '') ?? 0), charges = Math.abs(paise(raw.other_charges ?? '') ?? 0);
  const tax = cgst + sgst + igst + cess;
  const near = (a: number, b: number | null) => b != null && Math.abs(a - b) <= Math.max(100, Math.abs(ro));
  const lines = raw.lines ?? [];
  if (lines.length && total != null && total > 0) {
    const sum = lines.reduce((a, l) => a + Math.abs(paise(l.amount) ?? 0), 0);
    // The items may be before or after discount / charges, and with or without GST (thermal / MRP bills include it).
    const fits = near(sum, total) || near(sum, taxable) || near(sum - discount + charges, taxable) || near(sum - discount, taxable)
      || near(sum - discount + charges + tax, total) || near(sum + tax, total) || (raw.tax_inclusive === true && near(sum - discount + charges, total));
    if (!fits) flags.add(FLAGS.LINES_NOT_TOTAL);
  }
  const outflow = !(kind === 'sale' || kind === 'purchase_return');
  if (outflow && payMode === 'cash' && total != null && total > CASH_LIMIT_PAISE) flags.add(FLAGS.CASH_OVER_LIMIT);
  if (partyGstin && !GSTIN.test(partyGstin)) flags.add(FLAGS.GSTIN_FORMAT);
  if (((cgst || sgst) && igst) || cgst !== sgst) flags.add(FLAGS.GST_SPLIT);
  // Place of supply: same state as the supplier → CGST + SGST; another state → IGST (not under reverse charge).
  const supplierState = gstinOf(raw.seller_gstin)?.slice(0, 2) || null;
  const supplyState = stateCode(raw.place_of_supply) ?? (gstinOf(raw.buyer_gstin)?.slice(0, 2) || null);
  if (!raw.reverse_charge && supplierState && supplyState && /^\d{2}$/.test(supplierState) && !flags.has(FLAGS.GST_SPLIT)) {
    if (supplierState === supplyState ? igst > 0 : cgst + sgst > 0) flags.add(FLAGS.GST_TYPE_WRONG);
  }
  let value = taxable;
  if (taxable != null && total != null) {
    const diff = total - (taxable + cgst + sgst + igst + cess);
    // A printed round-off (or a few paise) is fine; so are charges printed outside the taxable value. Anything else
    // does not add up.
    const ok = (d: number) => d === 0 || d === ro || Math.abs(d) <= 100;
    // Insurance / freight printed apart from the taxable value belongs to what the goods cost; on a sale it is part of
    // the value only when the GST was worked out on it too. Left apart, the bill would not add up in Books.
    if (charges > 0 && !ok(diff) && ok(diff - charges)) {
      const gst = cgst + sgst + igst;
      const onAll = gst > 0 && [0.25, 3, 5, 12, 18, 28, 40].some((r) => Math.abs(((taxable + charges) * r) / 100 - gst) <= 100);
      if (kind !== 'sale' || onAll) value = taxable + charges;
    }
    if (!ok(diff) && !ok(diff - charges) && !ok(diff + discount) && !ok(diff - charges + discount)) flags.add(FLAGS.INVOICE_TAX_MISMATCH);
  }

  return {
    kind,
    direction: outflow ? 'outflow' : 'inflow',
    partyName,
    partyGstin,
    billNo: raw.invoice_no.trim() || null,
    txnAt: date ? new Date(`${date.slice(6, 10)}-${date.slice(3, 5)}-${date.slice(0, 2)}T06:30:00Z`) : receivedAt,
    amountPaise: total != null && total > 0 ? total : null,
    taxablePaise: value,
    cgstPaise: cgst || null,
    sgstPaise: sgst || null,
    igstPaise: igst || null,
    cessPaise: cess || null,
    roundOffPaise: Math.abs(ro) > 100 && Math.abs(ro) <= 1000 && value != null && total === value + cgst + sgst + igst + cess + ro ? ro : null,
    hsn: kind === 'sale' || kind === 'sale_return' ? hsnValues(raw, value) : null,
    asset: (docType === 'fixed_asset_bill' || raw.capital_goods === true) && kind === 'purchase',
    reverseCharge: !!raw.reverse_charge && kind === 'purchase',
    originalBillNo: isNote ? (raw.original_invoice_no ?? '').trim() || null : null,
    itcEvidence: side === 'buyer' && !!client.gstin && !!gstinOf(client.gstin) && gstinOf(raw.buyer_gstin) === gstinOf(client.gstin) && GSTIN.test(partyGstin ?? ''),
    sources: {
      amount: total != null && raw.total_printed !== false ? 'printed' : 'inferred',
      date: date ? 'printed' : receivedAt ? 'inferred' : undefined,
      tax: cgst || sgst || igst || cess ? 'printed' : undefined,
      party: flags.has(FLAGS.INVOICE_SIDE_UNCLEAR) ? 'inferred' : partyName ? 'printed' : undefined,
      payMode: printed ? 'printed' : handCash ? 'inferred' : undefined,
    },
    // A handwritten slip's own lines say best what it was for ("Tea 120 · Auto 80").
    description: (hand && lines.length ? lines.map((l) => `${l.item.trim()} ${l.amount.trim()}`.trim()).join(' · ') : raw.description).trim(),
    payMode,
    handwritten: hand,
    flags: [...flags],
  };
}

/** Every code's value, only when together they are exactly the taxable value; one code on the invoice covers all of it. */
function hsnValues(raw: InvoiceRaw, taxable: number | null): { hsn: string; taxablePaise: number }[] | null {
  if (!taxable || taxable <= 0) return null;
  const rows = (raw.hsn_values ?? []).map((r) => ({ hsn: r.hsn, taxablePaise: paise(r.taxable) ?? 0 }));
  if (rows.length) return rows.every((r) => r.taxablePaise > 0) && rows.reduce((n, r) => n + r.taxablePaise, 0) === taxable ? rows : null;
  const codes = [...new Set(raw.hsn.match(/(?<!\d)\d{4,8}(?!\d)/g) ?? [])];
  return codes.length === 1 && !(raw.unreadable ?? []).includes('hsn') ? [{ hsn: codes[0]!, taxablePaise: taxable }] : null;
}

/**
 * A handwritten expense note whose lines name different heads ("Tea 120, Auto 80, Petrol 500") → one entry per head
 * (Staff Welfare ₹120, Travelling ₹80, Fuel ₹500), so each line lands in its own ledger. Only when the lines add up to
 * the total; otherwise the single entry stays (flagged) for a person. Lines that name no standard head stay together.
 */
export function splitByHead(e: DocumentEntry, raw: InvoiceRaw): DocumentEntry[] {
  const lines = raw.lines ?? [];
  if (!e.handwritten || e.kind !== 'expense' || lines.length < 2 || e.amountPaise == null || e.flags.includes(FLAGS.LINES_NOT_TOTAL)) return [e];
  const groups = new Map<string, { paise: number; items: string[] }>();
  for (const l of lines) {
    const p = paise(l.amount);
    if (p == null || p <= 0) return [e];
    const head = expenseHeadOf(l.item) ?? '';
    const g = groups.get(head) ?? { paise: 0, items: [] };
    g.paise += p;
    g.items.push(`${l.item.trim()} ${l.amount.trim()}`.trim());
    groups.set(head, g);
  }
  const sum = [...groups.values()].reduce((a, g) => a + g.paise, 0);
  if (groups.size < 2 || sum !== e.amountPaise) return [e];
  return [...groups.values()].map((g) => ({
    ...e,
    amountPaise: g.paise,
    // The bill's GST belongs to the whole bill, not one part of it: no part claims it.
    itcEvidence: false,
    description: g.items.join(' · '),
    flags: e.flags.filter((f) => f !== FLAGS.CASH_OVER_LIMIT || g.paise > CASH_LIMIT_PAISE),
  }));
}

/** An entry with any critical flag waits in Review; otherwise it goes straight to the Ledger (and Books). */
export function needsReview(e: Pick<DocumentEntry, 'flags' | 'txnAt' | 'amountPaise'>): boolean {
  // No date or amount: it could never be posted, so a person fills it in.
  return !e.txnAt || e.amountPaise == null || e.flags.some((f) => FLAG_META[f].severity === 'critical');
}

/** Same invoice already in the Ledger: same kind, bill number and amount, and the same party (by GSTIN or name). */
/**
 * A Ledger entry that is money moving (a bank line, a row of a payment / cash list), not a bill. It may carry the
 * number of the bill it pays, but it is never that bill: a bill that arrives later is that payment's bill (merged or
 * settled), never a duplicate of it.
 */
export function isPaymentEntry(t: { billKind: string | null; source: string | null; bankLineId?: string | null; docPurpose?: string | null }): boolean {
  if (t.billKind) return false;
  return t.source === 'statement' || t.source === 'kanakku' || !!t.bankLineId || t.docPurpose === 'payment' || t.docPurpose === 'cash' || t.docPurpose === 'bank';
}

/**
 * A payment entry (isPaymentEntry) made for this bill: the same bill number, the same amount and the same party
 * (or no party on one side). Never matched on the amount alone.
 */
export function samePaymentFor(
  a: Pick<DocumentEntry, 'billNo' | 'amountPaise' | 'partyName'>,
  p: { billNo: string | null; amountPaise: number | null; partyName: string | null },
): boolean {
  const norm = (s: string | null | undefined) => (s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^0+/, '');
  if (!a.billNo || norm(a.billNo).length < 3 || norm(a.billNo) !== norm(p.billNo)) return false;
  if (a.amountPaise == null || a.amountPaise !== p.amountPaise) return false;
  return !a.partyName || !p.partyName || businessNameMatches(a.partyName, p.partyName);
}

/**
 * A Ledger entry made from a register row, and the bill itself arriving later: a register does not say whether a bill is
 * goods or an expense, so a purchase row and an expense bill with the same number, amount and party are one bill.
 */
export function sameAsRegisterRow(
  a: Pick<DocumentEntry, 'billNo' | 'amountPaise' | 'partyName' | 'partyGstin'> & { kind: EntryKind },
  b: Parameters<typeof sameInvoice>[1],
): boolean {
  const one = (k: string) => (k === 'expense' ? 'purchase' : k);
  return sameInvoice({ ...a, kind: one(a.kind) as EntryKind }, { ...b, billKind: one(b.billKind ?? 'expense') });
}

export function sameInvoice(
  a: Pick<DocumentEntry, 'kind' | 'billNo' | 'amountPaise' | 'partyName' | 'partyGstin'>,
  b: { billKind: string | null; billNo: string | null; amountPaise: number | null; partyName: string | null; partyGstin?: string | null },
): boolean {
  const norm = (s: string | null | undefined) => (s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^0+/, '');
  if (!a.billNo || !norm(a.billNo) || norm(a.billNo) !== norm(b.billNo)) return false;
  if (a.amountPaise == null || a.amountPaise !== b.amountPaise) return false;
  if ((b.billKind ?? 'expense') !== a.kind) return false;
  if (a.partyGstin && b.partyGstin) return a.partyGstin === b.partyGstin;
  return !a.partyName || !b.partyName || businessNameMatches(a.partyName, b.partyName);
}
