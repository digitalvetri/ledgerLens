/**
 * Invoices with their own text (printed by Tally): read exactly and without AI (core/tally-invoices), for the sorter and
 * the entry step. Also what a client's own papers say its GSTIN is, when the client has none on record yet.
 */
import { clientNameMatches } from '@ledgerlens/core/extraction/bill';
import type { InvoiceRaw } from '@ledgerlens/core/invoice-rows';
import { clientSide } from '@ledgerlens/core/document-entries';
import { pdfPageRows, type TextCell } from '@ledgerlens/core/statement-pdf';
import { readTallyInvoices, type TallyRead } from '@ledgerlens/core/tally-invoices';
import { and, auditLog, clients, eq, isNotNull, sql, transactions, withFirm } from '@ledgerlens/db';
import { enqueue, logger } from '@ledgerlens/server';

export const TALLY_READ = 'tally-text';

export interface PdfInvoices { pages: number; tally: TallyRead | null; bundle: boolean }

/** A PDF's pages: the Tally invoices on them, and whether most pages are an invoice each (a bundle, not a register). */
export async function pdfInvoices(buf: Buffer, mime: string): Promise<PdfInvoices | null> {
  if (mime !== 'application/pdf') return null;
  let pages: TextCell[][][];
  try {
    pages = await pdfPageRows(new Uint8Array(buf));
  } catch {
    return null; // locked or damaged: the usual reader says so
  }
  const numbered = pages.filter((p) => p.slice(0, 16).some((r) => r.some((c) => /^(tax )?invoice\s*(no|number|#)/i.test(c.s)))).length;
  return { pages: pages.length, tally: readTallyInvoices(pages), bundle: pages.length >= 2 && numbered >= pages.length * 0.6 };
}

/** sales_invoice / purchase_bill when every invoice on the file has the client on that side; null when mixed or unclear. */
export function tallyDocType(invoices: InvoiceRaw[], client: { name: string; gstin?: string | null }): 'sales_invoice' | 'purchase_bill' | null {
  if (!invoices.length || invoices.some((i) => i.is_credit_or_debit_note)) return null;
  const sides = new Set(invoices.map((i) => clientSide(i, client)));
  if (sides.size !== 1) return null;
  const [s] = sides;
  return s === 'seller' ? 'sales_invoice' : s === 'buyer' ? 'purchase_bill' : null;
}

/** The client's own GSTIN as its invoices print it: the same one on every invoice, beside the client's own name. */
export function ownGstin(invoices: InvoiceRaw[], clientName: string): string | null {
  const found = new Set<string>();
  for (const i of invoices) {
    const seller = clientNameMatches(i.seller_name, clientName), buyer = clientNameMatches(i.buyer_name, clientName);
    if (seller === buyer) return null;
    found.add(seller ? i.seller_gstin : i.buyer_gstin);
  }
  const [g] = found;
  return found.size === 1 && g && /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(g) ? g : null;
}

/**
 * User login (one business, its own papers): its GSTIN when the name they signed up with is not the one on the bills.
 * The one GSTIN that is on every bill of the file, always as the seller or always as the buyer, while the other side is at
 * least three different parties. Null when two could be it (all bills from one supplier) or anything does not fit.
 */
export function commonGstin(invoices: InvoiceRaw[]): string | null {
  const up = (v: string | null | undefined) => (v ?? '').toUpperCase().replace(/\s/g, '');
  const bills = invoices.filter((i) => !i.is_credit_or_debit_note);
  if (bills.length < 3) return null;
  const only = (side: 'seller' | 'buyer') => {
    const other = side === 'seller' ? 'buyer' : 'seller';
    const own = up(bills[0]![`${side}_gstin`]);
    if (!/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(own)) return null;
    if (bills.some((i) => up(i[`${side}_gstin`]) !== own || up(i[`${other}_gstin`]) === own)) return null;
    const parties = new Set(bills.map((i) => up(i[`${other}_gstin`]) || up(i[`${other}_name`])).filter(Boolean));
    return parties.size >= 3 ? own : null;
  };
  const s = only('seller'), b = only('buyer');
  return s && b ? null : s ?? b;
}

/**
 * Puts the GSTIN on a client that has none (one entered by a person is never replaced). Invoices held only because
 * their side could not be told are then entered again, from their saved reads.
 */
export async function setGstinIfBlank(firmId: string, clientId: string, gstin: string, documentId: string): Promise<boolean> {
  const held = await withFirm(firmId, async (tx) => {
    const set = await tx.update(clients).set({ gstin }).where(and(eq(clients.id, clientId), sql`coalesce(trim(${clients.gstin}), '') = ''`)).returning({ id: clients.id });
    if (!set.length) return null;
    await tx.insert(auditLog).values({ firmId, actorUserId: null, action: 'client.gstin_from_document', entity: 'client', entityId: clientId, meta: { gstin, documentId } });
    return tx.selectDistinct({ id: transactions.documentId }).from(transactions)
      .where(and(eq(transactions.clientId, clientId), eq(transactions.reviewState, 'needs_review'), sql`${transactions.validationFlags} @> array['INVOICE_SIDE_UNCLEAR']::text[]`, isNotNull(transactions.documentId)));
  });
  if (!held) return false;
  for (const h of held) if (h.id !== documentId) await enqueue('document-sort', { firmId, documentId: h.id!, enter: true }, { jobId: `doc-${h.id}-side-${Date.now()}` });
  logger.info({ firmId, clientId, documentId }, 'document: client GSTIN taken from its own papers');
  return true;
}
