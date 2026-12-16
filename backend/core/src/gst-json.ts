/**
 * GST portal JSON (GSTR-1 as filed / downloaded, GSTR-2B as generated) → the same GST facts an AI read produces, read
 * exactly from the file's own fields: nothing is guessed. Pure. Returns null when the JSON is not one of these returns.
 *
 * GSTR-1: { gstin, fp: "MMYYYY", b2b: [{ ctin, inv: [{ inum, idt, val, rchrg, itms: [{ itm_det: { txval, iamt, camt, samt } }] }] }],
 *           cdnr: [{ ctin, nt: [{ nt_num, nt_dt, val, itms }] }], b2cl: [{ inv }] }
 * GSTR-2B: { data: { gstin, rtnprd: "MMYYYY", docdata: { b2b: [{ ctin, trdnm, inv: [{ inum, dt, val, rev, itcavl, items:
 *           [{ txval, igst, cgst, sgst }] }] }], cdnr: [{ ctin, trdnm, nt: [{ ntnum, dt, val, rev, itcavl, items }] }] } } }
 */
import type { FactsRaw } from './doc-facts';

type Obj = Record<string, unknown>;
type GstRow = FactsRaw<'gst'>['invoices'][number];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const arr = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter((x): x is Obj => !!x && typeof x === 'object') : []);
const s = (v: unknown) => (v == null ? '' : String(v).trim());
/** Sum of a field over the items; '' when no item has it (never 0 for a missing figure). */
const sum = (items: Obj[], ...keys: string[]) => {
  let total = 0, seen = false;
  for (const it of items) {
    for (const k of keys) {
      const v = it[k];
      if (v == null || v === '') continue;
      const n = Number(v);
      if (Number.isFinite(n)) { total += n; seen = true; }
    }
  }
  return seen ? total.toFixed(2) : '';
};
/** "102026" → "Oct 2026" (the period as the other readers give it). */
export function gstPeriod(fp: string): string {
  const m = /^(\d{2})(\d{4})$/.exec(fp.trim());
  return m && Number(m[1]) >= 1 && Number(m[1]) <= 12 ? `${MONTHS[Number(m[1]) - 1]} ${m[2]}` : fp.trim();
}

const GSTIN = /\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]/;
/**
 * Whose return a GST portal file is: the taxpayer's GSTIN inside a portal JSON, else the one the portal puts in the
 * file's name ("GSTR3B_33ABCDE1234F1Z5_102026.pdf"). '' when neither says.
 */
export function gstReturnOwner(fileName: string, json?: string): string {
  if (json) {
    try {
      const top = JSON.parse(json) as Obj | null;
      const data = (top?.data && typeof top.data === 'object' ? top.data : top) as Obj | null;
      const own = GSTIN.exec(s(data?.gstin).toUpperCase())?.[0];
      if (own) return own;
    } catch { /* not JSON: the name may still say */ }
  }
  return GSTIN.exec(fileName.toUpperCase())?.[0] ?? '';
}
/** The same business: one PAN (characters 3–12), so another state's registration of the client is still the client. */
export const sameBusiness = (a: string, b: string) => a.slice(2, 12).toUpperCase() === b.slice(2, 12).toUpperCase();

export function parseGstJson(text: string): FactsRaw<'gst'> | null {
  let root: unknown;
  try { root = JSON.parse(text); } catch { return null; }
  if (!root || typeof root !== 'object') return null;
  const top = root as Obj;
  const data = (top.data && typeof top.data === 'object' ? top.data : top) as Obj;
  const docdata = data.docdata && typeof data.docdata === 'object' ? (data.docdata as Obj) : null;
  const empty = { outward_taxable: '', out_igst: '', out_cgst: '', out_sgst: '', itc_igst: '', itc_cgst: '', itc_sgst: '', cash_paid: '' };

  if (docdata) {
    // GSTR-2B: what suppliers filed for the client (input credit side).
    const invoices: GstRow[] = [];
    const row = (party: Obj, d: Obj, no: string, note: boolean): GstRow => {
      const items = arr(d.items);
      return {
        gstin: s(party.ctin), party: s(party.trdnm), invoice_no: no, date: s(d.dt), total: s(d.val),
        taxable: s(d.txval) || sum(items, 'txval'), igst: s(d.igst) || sum(items, 'igst'), cgst: s(d.cgst) || sum(items, 'cgst'), sgst: s(d.sgst) || sum(items, 'sgst'),
        note, form: 'GSTR-2B', itc_available: s(d.itcavl).toUpperCase() === 'N' ? 'no' : s(d.itcavl).toUpperCase() === 'Y' ? 'yes' : '', reverse_charge: s(d.rev).toUpperCase() === 'Y',
      };
    };
    for (const p of arr(docdata.b2b)) for (const i of arr(p.inv)) invoices.push(row(p, i, s(i.inum), false));
    for (const p of arr(docdata.b2ba)) for (const i of arr(p.inv)) invoices.push(row(p, i, s(i.inum), false));
    for (const p of arr(docdata.cdnr)) for (const n of arr(p.nt)) invoices.push(row(p, n, s(n.ntnum), s(n.typ).toUpperCase() !== 'D')); // a supplier's debit note adds credit, like an invoice
    return { form: 'GSTR-2B', period: gstPeriod(s(data.rtnprd)), invoices, summary: empty };
  }

  if ('fp' in data && ('b2b' in data || 'cdnr' in data || 'b2cl' in data || 'b2cs' in data)) {
    // GSTR-1: the client's own outward supplies (B2B and large B2C invoices, notes to registered buyers).
    const invoices: GstRow[] = [];
    const row = (ctin: string, d: Obj, no: string, date: string, note: boolean): GstRow => {
      const items = arr(d.itms).map((x) => (x.itm_det && typeof x.itm_det === 'object' ? (x.itm_det as Obj) : x));
      return {
        gstin: ctin, party: '', invoice_no: no, date, total: s(d.val),
        taxable: sum(items, 'txval'), igst: sum(items, 'iamt'), cgst: sum(items, 'camt'), sgst: sum(items, 'samt'),
        note, form: 'GSTR-1', itc_available: '', reverse_charge: s(d.rchrg).toUpperCase() === 'Y',
      };
    };
    for (const p of arr(data.b2b)) for (const i of arr(p.inv)) invoices.push(row(s(p.ctin), i, s(i.inum), s(i.idt), false));
    for (const p of arr(data.b2cl)) for (const i of arr(p.inv)) invoices.push(row('', i, s(i.inum), s(i.idt), false));
    for (const p of arr(data.cdnr)) for (const n of arr(p.nt)) invoices.push(row(s(p.ctin), n, s(n.nt_num), s(n.nt_dt), true));
    return { form: 'GSTR-1', period: gstPeriod(s(data.fp)), invoices, summary: empty };
  }
  return null;
}
