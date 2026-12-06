/**
 * GST set-off journal from Client Documents: a filed GSTR-3B whose figures agree with the Ledger is the evidence that
 * the month is final, so the month's set-off is posted (engine/gst.ts gstSetOffJournal). Never posted when they differ.
 */
import { gstSetOffJournal } from './engine/gst';
import { postVoucher } from './engine/posting';
import { AUTO_BOOKS_ACTOR, findCompany, inBooks } from './autoBooks';

export async function postGstSetOff(firmId: string, clientId: string, periodEnd: string): Promise<string> {
  const co = await findCompany(firmId, clientId);
  if (!co) return 'no Books company yet, GST set-off not posted';
  try {
    const r = await inBooks(firmId, () => gstSetOffJournal(co.id, periodEnd, AUTO_BOOKS_ACTOR, (input) => postVoucher(co.id, input, AUTO_BOOKS_ACTOR)));
    return r.note;
  } catch (e) {
    return `GST set-off not posted — ${(e as Error).message}`;
  }
}
