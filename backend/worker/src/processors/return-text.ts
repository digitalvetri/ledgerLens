/**
 * The reverse-charge lines of a GSTR-3B, from the text the PDF itself carries (the GST portal's return is a text PDF):
 * 3.1(d) inward supplies liable to reverse charge, and 4(A)(3) the credit on them. No AI. A scan has no text and gives
 * null: the figures are then said to be unread, never taken as nil.
 */
import { money } from '@ledgerlens/core/doc-facts';

export interface HeadTax { igstPaise: number; cgstPaise: number; sgstPaise: number }
export interface ReturnReverseCharge { liability: (HeadTax & { taxablePaise: number }) | null; credit: HeadTax | null }

const FIGURE = /^-?\d[\d,]*(\.\d{1,2})?$/;

export function reverseChargeLines(rows: readonly (readonly string[])[]): ReturnReverseCharge {
  let liability: ReturnReverseCharge['liability'] = null, credit: ReturnReverseCharge['credit'] = null;
  for (const row of rows) {
    const cells = row.map((c) => c.trim());
    const text = cells.join(' ').toLowerCase();
    if (!/reverse charge/.test(text)) continue;
    const words = cells.flatMap((c) => c.split(/\s+/)).map((c) => c.replace(/[₹]/g, ''));
    // The figures end the row; numbers inside the words ("other than 1 & 2 above") are not amounts.
    const cut = words.findLastIndex((c) => c && !FIGURE.test(c));
    const figures = words.slice(cut + 1).filter(Boolean).map((c) => money(c) ?? 0);
    // The portal prints: taxable, IGST, CGST, SGST, cess in 3.1; IGST, CGST, SGST, cess in 4(A). Fewer columns: not read.
    if (!liability && /(^|\s)(3\.1\s*)?\(d\)/.test(text) && (figures.length === 5 || figures.length === 4)) {
      liability = { taxablePaise: figures[0]!, igstPaise: figures[1]!, cgstPaise: figures[2]!, sgstPaise: figures[3]! };
    } else if (!credit && /(^|\s)(4\s*\(a\)\s*)?\(3\)/.test(text) && (figures.length === 4 || figures.length === 3)) {
      credit = { igstPaise: figures[0]!, cgstPaise: figures[1]!, sgstPaise: figures[2]! };
    }
  }
  return { liability, credit };
}

export interface Gstr1Totals extends HeadTax { taxablePaise: number; documents: number | null }

/** The totals a filed GSTR-1 prints ("Total Liability …": taxable, IGST, CGST, SGST, cess; "Net issued documents"). */
export function gstr1Totals(rows: readonly (readonly string[])[]): Gstr1Totals | null {
  let totals: HeadTax & { taxablePaise: number } | null = null, documents: number | null = null;
  for (const row of rows) {
    const text = row.join(' ').replace(/\s+/g, ' ').trim();
    if (/^total liability/i.test(text) && !totals) {
      const f = text.split(' ').filter((w) => /^-?\d[\d,]*\.\d{2}$/.test(w)).map((w) => money(w) ?? 0);
      if (f.length >= 4) totals = { taxablePaise: f[0]!, igstPaise: f[1]!, cgstPaise: f[2]!, sgstPaise: f[3]! };
    }
    const n = /net issued documents\D*(\d+)/i.exec(text) ?? /^(\d+) .*net issued documents/i.exec(text);
    if (n && documents == null) documents = Number(n[1]);
  }
  return totals && { ...totals, documents };
}

/** TDS paid under the rent section (194-I, 393 rent) on an income tax challan's own section table; null when none. */
export function rentTdsOnChallan(rows: readonly (readonly string[])[]): number | null {
  let sum = 0;
  for (const row of rows) {
    const text = row.join(' ').replace(/\s+/g, ' ');
    if (!/\brent\b|\b194-?\s?I(\(?[ab]\)?)?\b(?!A)/i.test(text)) continue;
    const amounts = [...text.matchAll(/(?:₹|rs\.?|ī)\s*([\d,]+(?:\.\d{2})?)/gi)].map((m) => money(m[1]!) ?? 0);
    if (amounts.length && amounts[0]! > 0) sum += amounts[0]!;
  }
  return sum || null;
}
