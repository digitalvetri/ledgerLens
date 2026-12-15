/**
 * A purchase bill that says its GST is payable on reverse charge but prints no tax. The client owes it all the same, so
 * the bill is never booked without the liability. The rate is taken only where the law fixes one for the service the
 * bill names (Notification 13/2017-CTR: goods transport 5%, an advocate 18%); for anything else the bill waits for it.
 */
import type { BookEntry } from '@ledgerlens/core/books-model';

const TRANSPORT = /\b(freight|goods transport|transporters?|transport|lorry|gta|cartage|roadways|carriers?)\b/i;
const ADVOCATE = /\b(advocates?|lawyers?|legal (fees?|services?|charges?))\b/i;
const stateOf = (g: string | null | undefined) => /^(\d{2})[A-Z0-9]{13}$/i.exec(g?.trim() ?? '')?.[1] ?? null;

export function reverseChargeTax(e: BookEntry, clientGstin: string | null): { entry: BookEntry } | { error: string } {
  const b = e.bill;
  if (!b?.reverseCharge || b.kind !== 'purchase' || (b.cgstPaise ?? 0) + (b.sgstPaise ?? 0) + (b.igstPaise ?? 0) > 0) return { entry: e };
  const said = `${e.partyName ?? ''} ${e.narration ?? ''} ${e.caption ?? ''}`;
  const rate = TRANSPORT.test(said) ? 5 : ADVOCATE.test(said) ? 18 : null;
  const from = stateOf(b.partyGstin), to = stateOf(clientGstin);
  if (!rate || !from || !to) {
    return { error: `This bill's GST is payable on reverse charge, but it prints no tax${rate ? ' and the two GSTINs needed to choose CGST + SGST or IGST are not both known' : ' and its rate is not known'}: enter the GST. Not posted` };
  }
  const value = b.taxablePaise && b.taxablePaise > 0 ? b.taxablePaise : e.amountPaise;
  const tax = Math.round((value * rate) / 100), half = Math.round(tax / 2);
  return { entry: { ...e, bill: { ...b, taxablePaise: value, ...(from === to ? { cgstPaise: half, sgstPaise: half } : { igstPaise: tax }) } } };
}
