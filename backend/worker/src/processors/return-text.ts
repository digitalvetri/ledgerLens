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
