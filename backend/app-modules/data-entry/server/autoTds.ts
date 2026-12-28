/**
 * TDS from a TDS document (Form 16A / 26AS / TDS working / 26Q data) into the client's Books — only rows that the
 * document prints AND that match an invoice in the Ledger; nothing is worked out from rates.
 *
 *   The client deducted (it paid a supplier):  Dr Supplier (against the bill) / Cr TDS Payable
 *   A customer deducted (it paid the client):  Dr TDS Receivable / Cr Customer (against the bill)
 *
 * The bank payment is net of TDS, so this journal is what settles the rest of the bill; the TDS challan later clears
 * TDS Payable. Each deduction posts once: its reference is the deduction itself (bill or party + day, amount), so reading
 * the same document again, or the same TDS on another paper (16A and 26AS), adds nothing.
 */
import { and, clientDocuments, eq, sql, withFirm } from '@ledgerlens/db';
import { prisma, alive } from './lib/prisma';
import { postVoucher } from './engine/posting';
import { sameName } from './accountingRules';
import { AUTO_BOOKS_ACTOR, findCompany, inBooks, namedIn } from './autoBooks';
import { MANUAL_NOTE, isManual } from '../../ledger/server/manual';

export interface TdsRow {
  party: string;
  weDeducted: boolean;
  tdsPaise: number;
  /** YYYY-MM-DD as printed (payment / credit date) */
  date: string;
  billNo: string | null;
  section: string;
}

const TDS_PAYABLE = { name: 'TDS Payable', under: 'Duties & Taxes' };
const TDS_RECEIVABLE = { name: 'TDS Receivable', under: 'Current Assets' };
const rs = (p: number) => `₹${(p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export async function postTdsRows(firmId: string, clientId: string, docId: string, rows: TdsRow[]): Promise<{ posted: number; notes: string[] }> {
  const notes: string[] = [];
  if (await isManual(firmId, clientId)) return { posted: 0, notes: [MANUAL_NOTE] };
  const co = await findCompany(firmId, clientId);
  if (!co) return { posted: 0, notes: ['No Books company for this client yet: TDS is posted once its invoices are in Books'] };
  return inBooks(firmId, async () => {
    const groups = await prisma.bookkeepingGroup.findMany({ where: { tallyCompanyId: co.id, ...alive }, select: { id: true, name: true } });
    const ledgers = await prisma.bookkeepingLedger.findMany({ where: { tallyCompanyId: co.id, ...alive }, select: { id: true, name: true } });
    const byName = (n: string) => ledgers.find((l) => l.name.trim().toLowerCase() === n.trim().toLowerCase());
    const ledgerFor = async (spec: { name: string; under: string }) => {
      const have = byName(spec.name);
      if (have) return have.id;
      const g = groups.find((x) => x.name.toLowerCase() === spec.under.toLowerCase());
      if (!g) throw new Error(`Group ${spec.under} is missing`);
      const made = await prisma.bookkeepingLedger.create({ data: { tallyCompanyId: co.id, name: spec.name, groupId: g.id } });
      ledgers.push({ id: made.id, name: spec.name });
      return made.id;
    };
    let posted = 0;
    // TDS booked with the payment itself ("10000 less TDS 1000"): the paper then only confirms it, one payment per row.
    const payable = ledgers.filter((l) => /^(tds payable|tax deducted at source payable)/i.test(l.name.trim())).map((l) => l.id);
    const withPayment = payable.length && rows.some((r) => r.weDeducted) ? (await prisma.bookkeepingVoucherEntry.findMany({
      where: { tallyCompanyId: co.id, ledgerId: { in: payable }, entryType: 'cr', voucher: { status: 'active', voucherTypeCode: 'payment', ...alive } },
      select: { amountPaise: true, voucher: { select: { id: true, voucherNumber: true, date: true, narration: true, entries: { select: { entryType: true, ledger: { select: { name: true } } } } } } },
    })).map((l) => ({ ...l.voucher, paise: Number(l.amountPaise) })) : [];
    const confirmed = new Set<string>();
    const paidWith = (r: TdsRow) => withPayment
      .filter((v) => !confirmed.has(v.id) && v.paise === r.tdsPaise && (v.date.slice(0, 7) === r.date.slice(0, 7) || Math.abs(Date.parse(v.date) - Date.parse(r.date)) <= 10 * 86_400_000)
        && (v.entries.some((e) => e.entryType === 'dr' && sameName(e.ledger.name, r.party) !== 'no') || namedIn(v.narration ?? '', r.party)))
      .sort((a, b) => Math.abs(Date.parse(a.date) - Date.parse(r.date)) - Math.abs(Date.parse(b.date) - Date.parse(r.date)))[0];
    for (const [i, r] of rows.entries()) {
      if (!(r.tdsPaise > 0)) continue;
      // Keyed by what the deduction IS (bill or party + day, amount, who deducted), not by the document: the same TDS
      // read again from another paper (Form 16A and 26AS, a re-upload) finds this journal and is not posted twice.
      const key = (v: string) => v.toUpperCase().replace(/[^A-Z0-9]/g, '');
      const ref = `TDS${r.weDeducted ? 'P' : 'R'}-${r.billNo ? key(r.billNo) : `${key(r.party).slice(0, 12)}${r.date.replace(/-/g, '')}`}-${r.tdsPaise}`.slice(0, 60);
      const legacyRef = `TDS-${docId.slice(0, 8)}-${i + 1}`; // journals posted before this key existed
      const done = await prisma.bookkeepingVoucher.findFirst({ where: { tallyCompanyId: co.id, referenceNumber: { in: [ref, legacyRef] }, status: 'active', ...alive }, select: { id: true } });
      if (done) continue;
      // One bill, one deduction: when another paper already put a different TDS on this bill (Form 16A ₹15,000, 26AS
      // ₹1,500), the second figure is not added — the difference is reported for a person to settle.
      if (r.billNo) {
        const other = await prisma.bookkeepingVoucher.findFirst({ where: { tallyCompanyId: co.id, referenceNumber: { startsWith: `TDS${r.weDeducted ? 'P' : 'R'}-${key(r.billNo)}-` }, status: 'active', ...alive }, select: { referenceNumber: true } });
        if (other) { notes.push(`${r.party}: bill ${r.billNo} already carries TDS ${rs(Number(other.referenceNumber?.split('-').pop() ?? 0))} in Books; this paper says ${rs(r.tdsPaise)} — not added, check which is right`); continue; }
      }
      const told = r.weDeducted ? paidWith(r) : undefined;
      if (told) { confirmed.add(told.id); notes.push(`${r.party}: TDS ${rs(r.tdsPaise)} is already in Books with the payment ${told.voucherNumber}`); continue; }
      const party = byName(r.party);
      if (!party) { notes.push(`${r.party}: no ledger in Books yet, TDS ${rs(r.tdsPaise)} not posted`); continue; }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(r.date)) { notes.push(`${r.party}: the TDS date is not printed, TDS ${rs(r.tdsPaise)} not posted`); continue; }
      const tdsLedger = await ledgerFor(r.weDeducted ? TDS_PAYABLE : TDS_RECEIVABLE);
      const bill = r.billNo ? [{ billRef: r.billNo, method: 'against', amountPaise: r.tdsPaise }] : undefined;
      const partyLine = { ledgerId: party.id, entryType: (r.weDeducted ? 'dr' : 'cr') as 'dr' | 'cr', amountPaise: r.tdsPaise, isPartyLedger: true, billAllocations: bill };
      const taxLine = { ledgerId: tdsLedger, entryType: (r.weDeducted ? 'cr' : 'dr') as 'dr' | 'cr', amountPaise: r.tdsPaise };
      try {
        await postVoucher(co.id, {
          voucherTypeCode: 'journal', date: r.date, referenceNumber: ref, partyLedgerId: party.id,
          narration: `TDS u/s ${r.section || '—'} ${r.weDeducted ? 'deducted from' : 'deducted by'} ${r.party}${r.billNo ? ` · bill ${r.billNo}` : ''}`,
          entries: [partyLine, taxLine],
        }, AUTO_BOOKS_ACTOR);
        posted++;
      } catch (e) {
        // The bill is not open in Books under that number: the TDS still settles the party, on account.
        try {
          if (!bill) throw e;
          await postVoucher(co.id, {
            voucherTypeCode: 'journal', date: r.date, referenceNumber: ref, partyLedgerId: party.id,
            narration: `TDS u/s ${r.section || '—'} ${r.weDeducted ? 'deducted from' : 'deducted by'} ${r.party}${r.billNo ? ` · bill ${r.billNo} (on account)` : ''}`,
            entries: [{ ...partyLine, billAllocations: undefined }, taxLine],
          }, AUTO_BOOKS_ACTOR);
          posted++;
        } catch (e2) {
          notes.push(`${r.party}: TDS ${rs(r.tdsPaise)} not posted — ${(e2 as Error).message}`);
        }
      }
    }
    return { posted, notes };
  });
}

/**
 * Rent paid less TDS: the bank shows only the net (60,750), the challan the TDS on it (6,750). When the month's rent in
 * Books and the challan's rent section fit one of the rent rates exactly (10% or 2% of the whole), the rent is brought to
 * its full amount: Dr Rent / Cr TDS Payable, which the challan then clears. Anything that does not fit is left alone.
 */
export async function postRentTds(firmId: string, clientId: string): Promise<number> {
  const docs = await withFirm(firmId, (tx) => tx.select({ id: clientDocuments.id, result: clientDocuments.result }).from(clientDocuments)
    .where(and(eq(clientDocuments.firmId, firmId), eq(clientDocuments.clientId, clientId), eq(clientDocuments.docType, 'tax_challan'), sql`${clientDocuments.result} ? 'rentTds'`)));
  if (!docs.length) return 0;
  const co = await findCompany(firmId, clientId);
  if (!co) return 0;
  let posted = 0;
  for (const d of docs) {
    const { paise, month } = d.result!.rentTds!;
    const [y, m] = month.split('-').map(Number) as [number, number];
    const last = `${month}-${new Date(Date.UTC(y, m, 0)).getUTCDate()}`;
    const rent = await inBooks(firmId, async () => {
      const ledgers = (await prisma.bookkeepingLedger.findMany({ where: { tallyCompanyId: co.id, ...alive }, select: { id: true, name: true } })).filter((l) => /\brent\b/i.test(l.name) && !/payable|received|income|advance|deposit|prepaid/i.test(l.name));
      const paid = await prisma.bookkeepingVoucherEntry.findMany({
        where: { tallyCompanyId: co.id, ledgerId: { in: ledgers.map((l) => l.id) }, entryType: 'dr', voucher: { status: 'active', voucherTypeCode: 'payment', date: { gte: `${month}-01`, lte: last }, ...alive } },
        select: { ledgerId: true, amountPaise: true },
      });
      const of = new Set(paid.map((p) => p.ledgerId));
      return of.size === 1 ? { name: ledgers.find((l) => of.has(l.id))!.name, paise: paid.reduce((n, p) => n + Number(p.amountPaise), 0) } : null;
    });
    if (!rent || ![9, 49].some((x) => Math.abs(rent.paise - paise * x) <= 100 * x)) continue;
    posted += (await postTdsRows(firmId, clientId, d.id, [{ party: rent.name, weDeducted: true, tdsPaise: paise, date: last, billNo: null, section: '194-I (rent)' }])).posted;
  }
  return posted;
}
