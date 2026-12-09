/**
 * Order → invoice conversion maths (Books → Purchase / Sales → Orders). Pure: the conversion screen and the server
 * use the same functions, so what the person confirmed is what posts.
 *
 * - An ORDER (purchase / sales order) never posts. Its lines are only the starting point of an invoice.
 * - An INVOICE line may come from an order line (orderLine = its index) or be added (orderLine = null).
 * - What is left on an order = ordered − billed by its invoices that are still active (a cancelled invoice gives
 *   its quantity / value back). Quantity is tracked per order line; value for the whole order.
 */
import { splitTax } from './voucherMath';

export interface OrderLine {
  description: string;
  hsn: string;
  unit: string;
  /** quantity × 1000 (as Books stores quantities) */
  qtyMilli: number;
  ratePaise: number;
  discountPaise: number;
  gstRateBp: number;
  /** the line value before GST */
  amountPaise: number;
}

export interface InvoiceLineDraft {
  orderLine: number | null;
  description: string;
  hsn: string;
  unit: string;
  qtyMilli: number;
  ratePaise: number;
  discountPaise: number;
  gstRateBp: number;
  cessPaise: number;
}

export interface ChargeDraft { label: string; ledgerId: string; amountPaise: number; gstRateBp: number }

export interface InvoiceLineComputed extends InvoiceLineDraft { taxablePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number }
export interface ChargeComputed extends ChargeDraft { cgstPaise: number; sgstPaise: number; igstPaise: number }

export interface InvoiceTotals {
  linesTaxablePaise: number;
  chargesPaise: number;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  cessPaise: number;
  /** before round-off */
  grossPaise: number;
  /** to the nearest rupee, when the person keeps the suggestion */
  suggestedRoundOffPaise: number;
  roundOffPaise: number;
  totalPaise: number;
}

/** A line's value before GST: quantity × rate − discount (never below zero). */
export const lineTaxable = (l: Pick<InvoiceLineDraft, 'qtyMilli' | 'ratePaise' | 'discountPaise'>) =>
  Math.max(0, Math.round((l.ratePaise * l.qtyMilli) / 1000) - l.discountPaise);

/** Every line and charge with its GST (CGST + SGST within the state, IGST across states) and the invoice totals. */
export function computeInvoice(lines: InvoiceLineDraft[], charges: ChargeDraft[], interState: boolean, roundOffPaise: number | null = null) {
  const outLines: InvoiceLineComputed[] = lines.map((l) => {
    const taxablePaise = lineTaxable(l);
    const t = splitTax(taxablePaise, l.gstRateBp, interState);
    return { ...l, taxablePaise, cgstPaise: t.cgst_paise, sgstPaise: t.sgst_paise, igstPaise: t.igst_paise };
  });
  const outCharges: ChargeComputed[] = charges.map((c) => {
    const t = splitTax(c.amountPaise, c.gstRateBp, interState);
    return { ...c, cgstPaise: t.cgst_paise, sgstPaise: t.sgst_paise, igstPaise: t.igst_paise };
  });
  const sum = <T,>(xs: T[], f: (x: T) => number) => xs.reduce((n, x) => n + f(x), 0);
  const linesTaxablePaise = sum(outLines, (l) => l.taxablePaise);
  const chargesPaise = sum(outCharges, (c) => c.amountPaise);
  const cgstPaise = sum(outLines, (l) => l.cgstPaise) + sum(outCharges, (c) => c.cgstPaise);
  const sgstPaise = sum(outLines, (l) => l.sgstPaise) + sum(outCharges, (c) => c.sgstPaise);
  const igstPaise = sum(outLines, (l) => l.igstPaise) + sum(outCharges, (c) => c.igstPaise);
  const cessPaise = sum(outLines, (l) => l.cessPaise);
  const grossPaise = linesTaxablePaise + chargesPaise + cgstPaise + sgstPaise + igstPaise + cessPaise;
  const suggestedRoundOffPaise = Math.round(grossPaise / 100) * 100 - grossPaise;
  const ro = roundOffPaise ?? suggestedRoundOffPaise;
  return {
    lines: outLines,
    charges: outCharges,
    totals: {
      linesTaxablePaise, chargesPaise, taxablePaise: linesTaxablePaise + chargesPaise, cgstPaise, sgstPaise, igstPaise, cessPaise,
      grossPaise, suggestedRoundOffPaise, roundOffPaise: ro, totalPaise: grossPaise + ro,
    } satisfies InvoiceTotals,
  };
}

/** What one earlier invoice billed against the order (only invoices still active count). */
export interface BilledInvoice {
  active: boolean;
  /** the invoice was altered in Books after it was made from the order: its value is read from Books now */
  altered: boolean;
  /** value before GST of the invoice now (Books) */
  currentTaxablePaise: number;
  lines: { orderLine: number | null; qtyMilli: number; taxablePaise: number }[];
}

export type OrderStatus = 'pending' | 'partial' | 'converted';

export interface OrderBalance {
  lines: { index: number; orderedQtyMilli: number; billedQtyMilli: number; remainingQtyMilli: number; orderedPaise: number; billedPaise: number }[];
  orderedPaise: number;
  billedPaise: number;
  remainingPaise: number;
  status: OrderStatus;
}

/** Ordered − billed, line by line (quantity) and for the order (value before GST). */
export function orderBalance(order: { lines: OrderLine[] }, invoices: BilledInvoice[]): OrderBalance {
  const live = invoices.filter((i) => i.active);
  const lines = order.lines.map((l, index) => {
    const mine = live.flatMap((i) => i.lines.filter((x) => x.orderLine === index));
    const billedQtyMilli = mine.reduce((n, x) => n + x.qtyMilli, 0);
    return {
      index, orderedQtyMilli: l.qtyMilli, billedQtyMilli, remainingQtyMilli: Math.max(0, l.qtyMilli - billedQtyMilli),
      orderedPaise: l.amountPaise, billedPaise: mine.reduce((n, x) => n + x.taxablePaise, 0),
    };
  });
  const orderedPaise = order.lines.reduce((n, l) => n + l.amountPaise, 0);
  // Value billed: what each live invoice is worth now (an invoice altered in Books counts at its altered value).
  const billedPaise = live.reduce((n, i) => n + (i.altered ? i.currentTaxablePaise : i.lines.reduce((m, x) => m + x.taxablePaise, 0)), 0);
  const remainingPaise = Math.max(0, orderedPaise - billedPaise);
  const allQty = lines.length > 0 && lines.every((l) => l.remainingQtyMilli === 0);
  const status: OrderStatus = billedPaise === 0 && live.length === 0 ? 'pending' : allQty || remainingPaise === 0 ? 'converted' : 'partial';
  return { lines, orderedPaise, billedPaise, remainingPaise, status };
}

/** One row of the order-vs-invoice comparison the person sees (and confirms) before posting. */
export interface ComparisonRow {
  kind: 'from_order' | 'added' | 'not_billed';
  description: string;
  orderLine: number | null;
  orderedQtyMilli: number | null;
  remainingBeforeQtyMilli: number | null;
  billedQtyMilli: number | null;
  remainingAfterQtyMilli: number | null;
  orderRatePaise: number | null;
  invoiceRatePaise: number | null;
  orderAmountPaise: number | null;
  invoiceAmountPaise: number | null;
  /** billed more than the order line still has */
  exceeds: boolean;
}

export interface Comparison {
  rows: ComparisonRow[];
  orderValuePaise: number;
  remainingBeforePaise: number;
  invoiceValuePaise: number;
  remainingAfterPaise: number;
  /** order lines' GST (at the order's rates) against the invoice's GST */
  orderTaxPaise: number;
  invoiceTaxPaise: number;
  exceedsQuantity: boolean;
  exceedsValue: boolean;
}

/** Order against the invoice being made: quantity, rate, amount, tax, added / unbilled lines, and what is left. */
export function compareWithOrder(order: { lines: OrderLine[] }, balance: OrderBalance, invoice: ReturnType<typeof computeInvoice>, interState: boolean): Comparison {
  const rows: ComparisonRow[] = [];
  const used = new Set<number>();
  for (const l of invoice.lines) {
    const o = l.orderLine != null ? order.lines[l.orderLine] : undefined;
    if (l.orderLine != null && o) {
      used.add(l.orderLine);
      const left = balance.lines[l.orderLine]!.remainingQtyMilli;
      // The same order line split over two invoice lines adds up.
      const already = rows.filter((r) => r.orderLine === l.orderLine).reduce((n, r) => n + (r.billedQtyMilli ?? 0), 0);
      const after = left - already - l.qtyMilli;
      rows.push({
        kind: 'from_order', description: l.description || o.description, orderLine: l.orderLine,
        orderedQtyMilli: o.qtyMilli, remainingBeforeQtyMilli: left - already, billedQtyMilli: l.qtyMilli, remainingAfterQtyMilli: Math.max(0, after),
        orderRatePaise: o.ratePaise, invoiceRatePaise: l.ratePaise, orderAmountPaise: o.amountPaise, invoiceAmountPaise: l.taxablePaise, exceeds: after < 0,
      });
    } else {
      rows.push({
        kind: 'added', description: l.description, orderLine: null, orderedQtyMilli: null, remainingBeforeQtyMilli: null, billedQtyMilli: l.qtyMilli,
        remainingAfterQtyMilli: null, orderRatePaise: null, invoiceRatePaise: l.ratePaise, orderAmountPaise: null, invoiceAmountPaise: l.taxablePaise, exceeds: false,
      });
    }
  }
  order.lines.forEach((o, i) => {
    const left = balance.lines[i]!.remainingQtyMilli;
    if (used.has(i) || left === 0) return;
    rows.push({
      kind: 'not_billed', description: o.description, orderLine: i, orderedQtyMilli: o.qtyMilli, remainingBeforeQtyMilli: left, billedQtyMilli: 0,
      remainingAfterQtyMilli: left, orderRatePaise: o.ratePaise, invoiceRatePaise: null, orderAmountPaise: o.amountPaise, invoiceAmountPaise: null, exceeds: false,
    });
  });
  const tax = (t: { cgst_paise: number; sgst_paise: number; igst_paise: number }) => t.cgst_paise + t.sgst_paise + t.igst_paise;
  const orderTaxPaise = order.lines.reduce((n, o) => n + tax(splitTax(o.amountPaise, o.gstRateBp, interState)), 0);
  const t = invoice.totals;
  const fromOrderValue = invoice.lines.filter((l) => l.orderLine != null).reduce((n, l) => n + l.taxablePaise, 0);
  const remainingAfterPaise = balance.remainingPaise - fromOrderValue;
  return {
    rows, orderValuePaise: balance.orderedPaise, remainingBeforePaise: balance.remainingPaise, invoiceValuePaise: t.taxablePaise,
    remainingAfterPaise: Math.max(0, remainingAfterPaise), orderTaxPaise, invoiceTaxPaise: t.cgstPaise + t.sgstPaise + t.igstPaise + t.cessPaise,
    exceedsQuantity: rows.some((r) => r.exceeds), exceedsValue: remainingAfterPaise < 0,
  };
}

/** "12", "12.5", "1,200.00" → the number (NaN-safe: 0). */
export const num = (s: string | null | undefined) => {
  const v = Number(String(s ?? '').replace(/[^0-9.-]/g, ''));
  return Number.isFinite(v) ? v : 0;
};
const paiseOf = (s: string | null | undefined) => Math.round(num(s) * 100);

/** An order as read from its document (facts kept on the client document) → order lines in Books units. */
export function orderLinesFromFacts(o: { lines: { description: string; hsn: string; qty: string; unit: string; rate: string; discount: string; gst_rate: string; amount: string }[] }): OrderLine[] {
  return o.lines.map((l) => {
    const qtyMilli = Math.round((num(l.qty) || 1) * 1000);
    const discountPaise = paiseOf(l.discount);
    const amount = paiseOf(l.amount);
    // The rate as printed; when only the amount is printed, the rate is the amount for one unit.
    const ratePaise = paiseOf(l.rate) || (amount ? Math.round(((amount + discountPaise) * 1000) / qtyMilli) : 0);
    return {
      description: l.description.trim(), hsn: l.hsn.trim(), unit: l.unit.trim(), qtyMilli, ratePaise, discountPaise,
      gstRateBp: Math.round(num(l.gst_rate) * 100), amountPaise: amount || Math.max(0, Math.round((ratePaise * qtyMilli) / 1000) - discountPaise),
    };
  });
}
