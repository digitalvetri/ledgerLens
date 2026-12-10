/**
 * GST set-off journal from Client Documents: a filed GSTR-3B whose figures agree with the Ledger is the evidence that
 * the month is final, so the month's set-off is posted (engine/gst.ts gstSetOffJournal). Never posted when they differ.
 */
import { gstSetOffJournal } from './engine/gst';
import { alterVoucher, postVoucher } from './engine/posting';
import { AUTO_BOOKS_ACTOR, findCompany, inBooks } from './autoBooks';
import { prisma, alive } from './lib/prisma';

export async function postGstSetOff(firmId: string, clientId: string, periodEnd: string): Promise<string> {
  const co = await findCompany(firmId, clientId);
  if (!co) return 'no Books company yet, GST set-off not posted';
  try {
    const refresh = { actor: AUTO_BOOKS_ACTOR, alter: (id: string, input: Parameters<typeof alterVoucher>[2]) => alterVoucher(co.id, id, input, AUTO_BOOKS_ACTOR) };
    const r = await inBooks(firmId, () => gstSetOffJournal(co.id, periodEnd, AUTO_BOOKS_ACTOR, (input) => postVoucher(co.id, input, AUTO_BOOKS_ACTOR), refresh));
    // A later month's set-off used the credit this month carried forward: each is worked out again, in date order.
    const later = await inBooks(firmId, () => prisma.bookkeepingVoucher.findMany({ where: { tallyCompanyId: co.id, referenceNumber: { startsWith: 'GST-SETOFF-' }, status: 'active', ...alive }, select: { referenceNumber: true } }));
    const ends = later.map((v) => (v.referenceNumber ?? '').slice('GST-SETOFF-'.length)).filter((d) => d > periodEnd).sort();
    const notes = [r.note];
    for (const end of ends) {
      const n = await inBooks(firmId, () => gstSetOffJournal(co.id, end, AUTO_BOOKS_ACTOR, (input) => postVoucher(co.id, input, AUTO_BOOKS_ACTOR), refresh));
      if (/worked out again/.test(n.note)) notes.push(n.note);
    }
    return notes.join('; ');
  } catch (e) {
    return `GST set-off not posted — ${(e as Error).message}`;
  }
}

export interface ItcHoldRow { billNo: string; party: string; date: string; igstPaise: number; cgstPaise: number; sgstPaise: number }

const INPUT = { igst: 'Input IGST', cgst: 'Input CGST', sgst: 'Input SGST' } as const;

/**
 * GSTR-2B says the input credit of a bill in Books is not available (on hold: GSTIN mismatch, supplier not filed…): the
 * bill's input GST moves from Input IGST / CGST / SGST to "… - ITC on Hold" (Current Assets), so the month's set-off
 * never uses it. Once per bill (its reference is the bill), whatever paper says it again.
 */
export async function postItcHold(firmId: string, clientId: string, rows: ItcHoldRow[]): Promise<string> {
  const co = await findCompany(firmId, clientId);
  if (!co) return 'no Books company yet, ITC on hold not moved';
  const key = (v: string) => v.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const done: string[] = [], notes: string[] = [];
  await inBooks(firmId, async () => {
    const groups = await prisma.bookkeepingGroup.findMany({ where: { tallyCompanyId: co.id, ...alive }, select: { id: true, name: true } });
    const ledgers = await prisma.bookkeepingLedger.findMany({ where: { tallyCompanyId: co.id, ...alive }, select: { id: true, name: true } });
    const byName = (n: string) => ledgers.find((l) => l.name.trim().toLowerCase() === n.toLowerCase());
    const ledgerFor = async (name: string, under: string) => {
      const have = byName(name);
      if (have) return have.id;
      const g = groups.find((x) => x.name.toLowerCase() === under.toLowerCase());
      if (!g) throw new Error(`Group ${under} is missing`);
      const made = await prisma.bookkeepingLedger.create({ data: { tallyCompanyId: co.id, name, groupId: g.id } });
      ledgers.push({ id: made.id, name });
      return made.id;
    };
    for (const r of rows) {
      const ref = `ITCHOLD-${key(r.billNo)}`.slice(0, 60);
      if (await prisma.bookkeepingVoucher.findFirst({ where: { tallyCompanyId: co.id, referenceNumber: ref, status: 'active', ...alive }, select: { id: true } })) continue;
      const parts = (['igst', 'cgst', 'sgst'] as const).map((k) => [k, k === 'igst' ? r.igstPaise : k === 'cgst' ? r.cgstPaise : r.sgstPaise] as const).filter(([, p]) => p > 0);
      if (!parts.length) continue;
      if (parts.some(([k]) => !byName(INPUT[k]))) { notes.push(`${r.billNo}: its input GST is not in Books yet`); continue; }
      const entries: { ledgerId: string; entryType: 'dr' | 'cr'; amountPaise: number }[] = [];
      for (const [k, p] of parts) {
        entries.push({ ledgerId: await ledgerFor(`${INPUT[k]} - ITC on Hold`, 'Current Assets'), entryType: 'dr' as const, amountPaise: p });
        entries.push({ ledgerId: byName(INPUT[k])!.id, entryType: 'cr' as const, amountPaise: p });
      }
      try {
        await postVoucher(co.id, { voucherTypeCode: 'journal', date: r.date, referenceNumber: ref, narration: `ITC on hold as per GSTR-2B: ${r.party} bill ${r.billNo}`, entries }, AUTO_BOOKS_ACTOR);
        done.push(r.billNo);
      } catch (e) { notes.push(`${r.billNo}: ITC on hold not moved — ${(e as Error).message}`); }
    }
  });
  return [done.length ? `ITC on hold moved for ${done.join(', ')}` : '', ...notes].filter(Boolean).join('; ');
}

/** The bills whose input credit is on hold in Books (moved by postItcHold), as bill-number keys. */
export async function itcOnHoldBills(firmId: string, clientId: string): Promise<string[]> {
  const co = await findCompany(firmId, clientId);
  if (!co) return [];
  const vs = await inBooks(firmId, () => prisma.bookkeepingVoucher.findMany({ where: { tallyCompanyId: co.id, referenceNumber: { startsWith: 'ITCHOLD-' }, status: 'active', ...alive }, select: { referenceNumber: true } }));
  return vs.map((v) => (v.referenceNumber ?? '').slice('ITCHOLD-'.length));
}
