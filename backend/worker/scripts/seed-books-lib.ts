/**
 * Books & Tally sample data (§9), built through the REAL pipeline: captures (WhatsApp-shaped) → ingest-media →
 * mock extract / rules text parser / statement-intake → books → tally. Everything is deterministic, and the
 * expected tally numbers are derived from the PLAN (what was planted), not from the database — so the test can
 * compare plan vs. what the engine actually produced.
 */
import { randomUUID } from 'node:crypto';
import ExcelJS from 'exceljs';
import { detectDateFormat, encryptSecret, findHeaderRow, headerFingerprint, MockExtractor, readStatement, suggestMapping, writeMockPng } from '@ledgerlens/core';
import { billRaw, otherRaw } from '@ledgerlens/core/testutil';
import { writeMockPdf } from '@ledgerlens/core/mockpdf';
import { makeStatementPdf } from '@ledgerlens/core/statement-pdf-make';
import { MockStatementExtractor, writeMockStatementPng } from '@ledgerlens/core/statement-extractor';
import type { ExtractionInput } from '@ledgerlens/core/extraction/schema';
import { and, bankAccounts, bankMappings, bankStatements, captures, eq, firms, withFirm } from '@ledgerlens/db';
import { makeGroup } from '@ledgerlens/db/testkit';
import { keys, loadTallyReport, putObject, releaseAwaitingKey } from '@ledgerlens/server';
import { ingestMedia } from '../src/processors/ingest';
import { processExtract } from '../src/processors/extract';
import { parseTextCapture } from '../src/processors/parse-text';
import { statementIntake } from '../src/processors/statement-intake';
import { reconcile } from '../src/processors/reconcile';

// ---------------------------------------------------------------- plan types
type BankFmt = 'csv' | 'xlsx' | 'pdf' | 'pdf_locked' | 'image_and_pdf';
interface BankPlan { key: string; name: string; last4: string; ifsc: string; fmt: BankFmt; tmpl: 'sbi' | 'hdfc' | 'icici' | 'axis' }
interface ClientPlan { name: string; group: string; banks: BankPlan[]; noKeyScenario?: boolean }
interface PLine { bank: number; at: Date; narration: string; ref: string; debit: number; credit: number; proof: boolean; ignored: boolean }
interface PNotInBank { at: Date; bank: number | null }
export interface Scope { lines: number; ignored: number; matched: number; missingProof: number; proofNotInBank: number; coverage: number }
export type Expected = Record<string, Record<string, Record<string, Scope>>>;

export const CLIENTS: ClientPlan[] = [
  { name: 'Ravi Textiles', group: 'Ravi Textiles – Accounts', banks: [{ key: 'sbi', name: 'SBI', last4: '4417', ifsc: 'SBIN0001234', fmt: 'csv', tmpl: 'sbi' }, { key: 'hdfc', name: 'HDFC Bank', last4: '2231', ifsc: 'HDFC0000456', fmt: 'xlsx', tmpl: 'hdfc' }] },
  { name: 'Kovai Traders', group: 'Kovai Traders Bookkeeping', banks: [{ key: 'icici', name: 'ICICI Bank', last4: '9910', ifsc: 'ICIC0006081', fmt: 'pdf', tmpl: 'icici' }, { key: 'axis', name: 'Axis Bank', last4: '0456', ifsc: 'UTIB0000123', fmt: 'pdf_locked', tmpl: 'axis' }] },
  { name: 'Anand Hardware', group: 'Anand Hardware 🔧', banks: [{ key: 'hdfc', name: 'HDFC Bank', last4: '7781', ifsc: 'HDFC0000789', fmt: 'image_and_pdf', tmpl: 'hdfc' }], noKeyScenario: true },
];
export const AXIS_PASSWORD = 'kovai123';
const MONTHS = [9, 10] as const; // Oct, Nov 2026 (0-based month)
export const SCOPES = { '2026-10': ['2026-10-01', '2026-10-31'], '2026-11': ['2026-11-01', '2026-11-30'], 'oct-nov': ['2026-10-01', '2026-11-30'] } as const;

const at = (m: number, d: number, h = 6, mi = 30) => new Date(Date.UTC(2026, m, d, h, mi)); // 12:00 IST by default
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const istParts = (d: Date) => {
  const x = new Date(d.getTime() + 330 * 60_000);
  return { y: x.getUTCFullYear(), m: x.getUTCMonth(), d: x.getUTCDate(), h: x.getUTCHours(), mi: x.getUTCMinutes() };
};
const upiTime = (d: Date) => {
  const p = istParts(d);
  return `${p.d} ${MON[p.m]} ${p.y}, ${((p.h + 11) % 12) + 1}:${String(p.mi).padStart(2, '0')} ${p.h < 12 ? 'am' : 'pm'}`;
};
const ddmmyyyy = (d: Date) => {
  const p = istParts(d);
  return `${String(p.d).padStart(2, '0')}/${String(p.m + 1).padStart(2, '0')}/${p.y}`;
};
const rupees = (paise: number) => (paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const PARTIES = ['KUMAR YARNS', 'SRI RAM AGENCIES', 'VELAN PACKAGING', 'LAKSHMI TRANSPORT', 'MURUGAN FABRICS', 'SELVAM STORES', 'ANNAI TEXTILES', 'GURU ELECTRICALS'];
const title = (s: string) => s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());

/** Builds the full plan for one client (deterministic). */
export function planClient(ci: number, c: ClientPlan) {
  let k = 0;
  const amount = () => (700 + ci * 41 + k++ * 213) * 100; // unique whole-rupee amounts per client
  let u = 0;
  const utr = () => `33${String(ci + 1)}${String(1_000_000 + u++).padStart(9, '0')}`.slice(0, 12);
  const lines: PLine[] = [];
  const notInBank: PNotInBank[] = [];
  type Shot = { kind: 'shot'; at: Date; amount: number; dir: 'out' | 'in'; utr: string; party: string; ownMasked: string | null; seed: number; resendOf?: number; utrDupOf?: string };
  type Text = { kind: 'text'; at: Date; body: string };
  type Bill = { kind: 'bill'; at: Date; raw: ExtractionInput; pdf?: boolean; seed: number };
  type Other = { kind: 'other'; at: Date; seed: number };
  const items: (Shot | Text | Bill | Other)[] = [];
  const nb = c.banks.length;
  let seed = ci * 1000;

  for (const m of MONTHS) {
    const shots: Shot[] = [];
    // 30 screenshots that are in the bank (alternating out/in, spread across banks)
    for (let i = 0; i < 30; i++) {
      const day = 3 + (i % 23);
      const t = at(m, day, 4 + (i % 8));
      const bank = i % nb;
      const dir = i % 3 === 2 ? 'in' : 'out';
      const amt = amount();
      const party = PARTIES[i % PARTIES.length]!;
      const id = utr();
      // One cross-bank proof per client (Oct): the screenshot says one bank, the money left from the other.
      const cross = nb > 1 && m === 9 && i === 4;
      const ownBank = cross ? (bank + 1) % nb : bank;
      shots.push({ kind: 'shot', at: t, amount: amt, dir, utr: id, party, ownMasked: i % 5 === 0 ? null : `XXXX${c.banks[ownBank]!.last4}`, seed: seed++ });
      lines.push({ bank, at: t, narration: `UPI/${dir === 'out' ? 'DR' : 'CR'}/${id}/${party.slice(0, 12)}`, ref: id, debit: dir === 'out' ? amt : 0, credit: dir === 'in' ? amt : 0, proof: true, ignored: false });
    }
    items.push(...shots);
    // proofs that are not in any bank: Oct 1, Nov 2
    for (let i = 0; i < (m === 9 ? 1 : 2); i++) {
      const t = at(m, 10 + i * 5, 9);
      items.push({ kind: 'shot', at: t, amount: amount(), dir: 'out', utr: utr(), party: 'CASH WITHDRAWAL SHOP', ownMasked: null, seed: seed++ });
      notInBank.push({ at: t, bank: null });
    }
    // 2 duplicates per client: an exact re-send (Oct) and the same UTR on a different picture (Nov)
    if (m === 9) items.push({ ...shots[0]!, at: new Date(shots[0]!.at.getTime() + 3600_000), resendOf: shots[0]!.seed });
    else items.push({ ...shots[1]!, at: new Date(shots[1]!.at.getTime() + 7200_000), seed: seed++, utrDupOf: shots[1]!.utr });
    // 4 bank lines per month with no proof at all
    for (let i = 0; i < 4; i++) {
      const id = utr();
      const amt = amount();
      lines.push({ bank: i % nb, at: at(m, 6 + i * 5, 5), narration: i % 2 ? `IMPS/P2A/${id}/VENDOR` : `UPI/DR/${id}/UNKNOWN PAYEE`, ref: id, debit: amt, credit: 0, proof: false, ignored: false });
    }

    // ---- text messages (~10): cash, upi, bank hints, Tanglish, chat
    const cashA = amount() / 100;
    const cashB = amount() / 100;
    const cashC = amount() / 100;
    items.push({ kind: 'text', at: at(m, 4, 3), body: m === 9 ? 'tea 40 cash' : 'tea and snacks 60 cash' });
    items.push({ kind: 'text', at: at(m, 5, 3), body: `petrol ${cashA} cash` });
    items.push({ kind: 'text', at: at(m, 7, 3), body: `${cashB} kuduthen murugan ku cash` });
    items.push({ kind: 'text', at: at(m, 8, 3), body: `salary ${cashC} suresh cash` });
    const upiAmt = amount();
    const upiAt = at(m, 12, 7);
    items.push({ kind: 'text', at: upiAt, body: `paid ${upiAmt / 100} to Ravi gpay` });
    lines.push({ bank: 0, at: upiAt, narration: `UPI/DR/${utr()}/RAVI K`, ref: 'UPI', debit: upiAmt, credit: 0, proof: true, ignored: false });
    const recdAmt = amount();
    const recdAt = at(m, 14, 7);
    items.push({ kind: 'text', at: recdAt, body: `recd ${recdAmt / 100} from selvam stores neft` });
    lines.push({ bank: nb - 1, at: recdAt, narration: `NEFT/N${ci}${m}${k}/SELVAM STORES`, ref: `N${ci}${m}${k}`, debit: 0, credit: recdAmt, proof: true, ignored: false });
    const rtgsAmt = amount();
    const rtgsAt = at(m, 16, 7);
    items.push({ kind: 'text', at: rtgsAt, body: `${rtgsAmt / 100} ${c.banks[0]!.key} rtgs to supplier` });
    lines.push({ bank: 0, at: rtgsAt, narration: `RTGS/R${ci}${m}${k}/SUPPLIER`, ref: `R${ci}${m}${k}`, debit: rtgsAmt, credit: 0, proof: true, ignored: false });
    if (m === 10) items.push({ kind: 'text', at: at(m, 18, 3), body: `paid ${amount() / 100} and ${amount() / 100} cash for loading` }); // → Review (MULTI_AMOUNT), cash
    items.push({ kind: 'text', at: at(m, 9, 2), body: 'ok sir' });
    items.push({ kind: 'text', at: at(m, 11, 2), body: 'call me at 10:30 tomorrow' });
    items.push({ kind: 'text', at: at(m, 13, 2), body: 'bill anupuren' });

    // ---- shop bills / invoices (~8)
    const petrol = amount();
    const petrolAt = at(m, 19, 8);
    items.push({ kind: 'bill', at: petrolAt, seed: seed++, raw: billRaw({ merchant_name: 'HP Petrol Bunk', bill_no: `HP${ci}${m}`, bill_date: ddmmyyyy(petrolAt), total_amount: rupees(petrol), totals_seen: [rupees(petrol)], pay_mode_printed: 'card', card_last4: '9876' }) });
    lines.push({ bank: 0, at: new Date(petrolAt.getTime() + 2 * 86_400_000), narration: `POS 9876 HP PETROL BUNK`, ref: `POS${ci}${m}`, debit: petrol, credit: 0, proof: true, ignored: false });
    items.push({ kind: 'bill', at: at(m, 20, 5), seed: seed++, raw: billRaw({ merchant_name: 'Annapoorna Tea Stall', bill_no: `T${ci}${m}`, bill_date: ddmmyyyy(at(m, 20)), total_amount: rupees(amount()), totals_seen: [], pay_mode_printed: 'cash' }) });
    items.push({ kind: 'bill', at: at(m, 21, 5), seed: seed++, raw: billRaw({ merchant_name: 'Sri Vinayaka Stationery', bill_no: `S${ci}${m}`, bill_date: ddmmyyyy(at(m, 21)), total_amount: rupees(amount()), totals_seen: [], pay_mode_printed: 'cash' }) });
    const inv = amount();
    const invAt = at(m, 22, 6);
    items.push({ kind: 'bill', at: invAt, pdf: true, seed: seed++, raw: billRaw({ merchant_name: 'Coimbatore Yarn Mills', merchant_gstin: '33ABCDE1234F1Z5', bill_no: `CYM/${m + 1}/${ci}`, bill_date: ddmmyyyy(invAt), total_amount: rupees(inv), totals_seen: [rupees(Math.round(inv / 1.18)), rupees(inv)], pay_mode_printed: 'bank_transfer' }) });
    // A WhatsApp PDF bill is filed in the client's Documents (not read as a capture), so it is not a bank-line proof here.
    lines.push({ bank: nb - 1, at: invAt, narration: `NEFT/I${ci}${m}/COIMBATORE YARN`, ref: `I${ci}${m}`, debit: inv, credit: 0, proof: false, ignored: false });
    const dupShot = shots.find((s, i) => i > 0 && s.dir === 'out')!; // a bill for a payment already sent as a screenshot → merged
    items.push({ kind: 'bill', at: new Date(dupShot.at.getTime() + 1800_000), seed: seed++, raw: billRaw({ merchant_name: title(dupShot.party), bill_no: `D${ci}${m}`, bill_date: ddmmyyyy(dupShot.at), total_amount: rupees(dupShot.amount), totals_seen: [rupees(dupShot.amount)], pay_mode_printed: 'upi' }) });
    if (m === 9) items.push({ kind: 'bill', at: at(m, 23, 5), seed: seed++, raw: billRaw({ merchant_name: 'Confusing Mart', bill_no: `X${ci}`, bill_date: ddmmyyyy(at(m, 23)), total_amount: null, totals_seen: [rupees(amount()), rupees(amount())], pay_mode_printed: 'cash' }) }); // → Review (MULTI_TOTAL), cash
    const sale = amount();
    const saleAt = at(m, 24, 6);
    items.push({ kind: 'bill', at: saleAt, seed: seed++, raw: billRaw({ merchant_name: c.name, bill_no: `INV-${m + 1}${ci}`, bill_date: ddmmyyyy(saleAt), total_amount: rupees(sale), totals_seen: [rupees(sale)], pay_mode_printed: 'bank_transfer' }) }); // own sales invoice → inflow
    lines.push({ bank: 0, at: saleAt, narration: `NEFT/C${ci}${m}/GURU ELECTRICALS`, ref: `C${ci}${m}`, debit: 0, credit: sale, proof: true, ignored: false });
    items.push({ kind: 'other', at: at(m, 25, 5), seed: seed++ });

    // ---- lines that need no proof
    if (m === 9) {
      lines.push({ bank: 0, at: at(m, 15, 1), narration: 'ANNUAL FEE CHGS DEBIT CARD', ref: 'CHG', debit: 590_00, credit: 0, proof: false, ignored: true });
      lines.push({ bank: 0, at: at(m, 15, 2), narration: 'GST ON CHGS', ref: 'GST', debit: 106_20, credit: 0, proof: false, ignored: true });
    } else {
      lines.push({ bank: 0, at: at(m, 25, 1), narration: 'SMS CHGS QTR', ref: 'SMS', debit: 17_70, credit: 0, proof: false, ignored: true });
      lines.push({ bank: nb - 1, at: at(m, 26, 1), narration: 'INT PD ON SB A/C', ref: 'INT', debit: 0, credit: 342_00, proof: false, ignored: true });
      if (nb > 1) {
        const own = amount();
        lines.push({ bank: 0, at: at(m, 17, 1), narration: `TRF TO OWN A/C XX${c.banks[1]!.last4} SELF`, ref: 'TRF', debit: own, credit: 0, proof: false, ignored: true });
        lines.push({ bank: 1, at: at(m, 17, 1), narration: `TRF FROM A/C XX${c.banks[0]!.last4} SELF`, ref: 'TRF', debit: 0, credit: own, proof: false, ignored: true });
      }
    }
  }
  lines.sort((a, b) => a.at.getTime() - b.at.getTime() || a.narration.localeCompare(b.narration));
  return { lines, notInBank, items };
}

/** Expected tally numbers from the plan. */
export function expectedFor(c: ClientPlan, plan: ReturnType<typeof planClient>): Record<string, Record<string, Scope>> {
  const out: Record<string, Record<string, Scope>> = {};
  const day = (d: Date) => {
    const p = istParts(d);
    return `${p.y}-${String(p.m + 1).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
  };
  const filters: [string, number[]][] = [['all', c.banks.map((_, i) => i)], ...c.banks.map((b, i) => [b.key, [i]] as [string, number[]])];
  for (const [fk, banks] of filters) {
    out[fk] = {};
    for (const [sk, [from, to]] of Object.entries(SCOPES)) {
      const ls = plan.lines.filter((l) => banks.includes(l.bank) && day(l.at) >= from && day(l.at) <= to);
      const ignored = ls.filter((l) => l.ignored).length;
      const matched = ls.filter((l) => l.proof && !l.ignored).length;
      const missing = ls.filter((l) => !l.proof && !l.ignored).length;
      const nib = plan.notInBank.filter((p) => day(p.at) >= from && day(p.at) <= to && (p.bank == null || banks.includes(p.bank))).length;
      const denom = ls.length - ignored;
      out[fk]![sk] = { lines: ls.length, ignored, matched, missingProof: missing, proofNotInBank: nib, coverage: denom ? Math.round((matched / denom) * 10_000) / 10_000 : 1 };
    }
  }
  return out;
}

// ---------------------------------------------------------------- statement files
async function sbiCsv(lines: PLine[], opening: number) {
  let bal = opening;
  const d = (x: Date) => {
    const p = istParts(x);
    return `${String(p.d).padStart(2, '0')} ${MON[p.m]} ${p.y}`;
  };
  const q = (s: string) => `"${s}"`;
  const rows = ['Txn Date,Value Date,Description,Ref No./Cheque No.,Debit,Credit,Balance'];
  for (const l of lines) {
    bal += l.credit - l.debit;
    rows.push([d(l.at), d(l.at), l.narration, l.ref, l.debit ? q(rupees(l.debit)) : '', l.credit ? q(rupees(l.credit)) : '', q(rupees(bal))].join(','));
  }
  return Buffer.from(rows.join('\n') + '\n');
}
async function hdfcXlsx(lines: PLine[], opening: number, last4: string) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Statement');
  ws.addRow(['HDFC BANK Ltd.']);
  ws.addRow([`Account No : XXXXXXXX${last4}`]);
  ws.addRow([]);
  ws.addRow(['Date', 'Narration', 'Chq./Ref.No.', 'Value Dt', 'Withdrawal Amt.', 'Deposit Amt.', 'Closing Balance']);
  let bal = opening;
  const d = (x: Date) => {
    const p = istParts(x);
    return `${String(p.d).padStart(2, '0')}/${String(p.m + 1).padStart(2, '0')}/${String(p.y).slice(2)}`;
  };
  for (const l of lines) {
    bal += l.credit - l.debit;
    ws.addRow([d(l.at), l.narration, l.ref, d(l.at), l.debit ? rupees(l.debit) : '', l.credit ? rupees(l.credit) : '', rupees(bal)]);
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}
function mockImageStatement(lines: PLine[], opening: number, b: BankPlan) {
  let bal = opening;
  const out = lines.map((l) => {
    bal += l.credit - l.debit;
    return { date: ddmmyyyy(l.at), narration: l.narration, ref: l.ref, debit: l.debit ? rupees(l.debit) : null, credit: l.credit ? rupees(l.credit) : null, balance: rupees(bal) };
  });
  return writeMockStatementPng({ bank_name: b.name, account_masked: `XXXXXX${b.last4}`, period_from: out[0]?.date ?? null, period_to: out[out.length - 1]?.date ?? null, opening_balance: rupees(opening), closing_balance: rupees(bal), lines: out, issues: [] } as never, { seed: 77 });
}

// ---------------------------------------------------------------- run
const mock = { primary: new MockExtractor({ modelName: 'claude-haiku-5-5' }), fallback: new MockExtractor({ modelName: 'claude-sonnet-5-5' }) };
const statementAi = new MockStatementExtractor();

export interface SeededClient { name: string; clientId: string; groupId: string; accounts: Record<string, string> }
export interface SeedResult { clients: SeededClient[]; expected: Expected; log: string[]; awaiting: { before: Record<string, number>; after: Record<string, number> } }

export async function seedBooksIntoFirm(firmId: string, opts: { log?: (s: string) => void } = {}): Promise<SeedResult> {
  // Run the pipeline inline: no jobs are queued, so a running worker (which may use the real AI extractor) never
  // races the seed for the same captures/statements.
  const prevInline = process.env.LL_INLINE_PIPELINE;
  process.env.LL_INLINE_PIPELINE = '1';
  try {
    return await seedInner(firmId, opts);
  } finally {
    if (prevInline === undefined) delete process.env.LL_INLINE_PIPELINE;
    else process.env.LL_INLINE_PIPELINE = prevInline;
  }
}

async function seedInner(firmId: string, opts: { log?: (s: string) => void }): Promise<SeedResult> {
  const log: string[] = [];
  const say = (s: string) => {
    log.push(s);
    opts.log?.(s);
  };
  const keyEnc = encryptSecret('sk-ant-demo-placeholder', process.env.ENCRYPTION_KEY!);
  await withFirm(firmId, (tx) => tx.update(firms).set({ anthropicKeyEnc: keyEnc, anthropicKeyHint: 'demo' }).where(eq(firms.id, firmId)));
  const expected: Expected = {};
  const clients: SeededClient[] = [];
  let connectionId: string | undefined;
  const awaiting = { before: {} as Record<string, number>, after: {} as Record<string, number> };

  for (const [ci, c] of CLIENTS.entries()) {
    const g = await makeGroup(firmId, { name: c.group, clientName: c.name, connectionId, botIsAdmin: ci === 0 });
    connectionId = g.connectionId;
    const plan = planClient(ci, c);
    expected[c.name] = expectedFor(c, plan);
    // Bank accounts (the Cash account is created by the database trigger)
    const accounts: Record<string, string> = {};
    await withFirm(firmId, async (tx) => {
      for (const b of c.banks) {
        const [a] = await tx
          .insert(bankAccounts)
          .values({ firmId, clientId: g.clientId, kind: 'bank', bankName: b.name, accountMasked: `XX${b.last4}`, last4: b.last4, ifsc: b.ifsc, openingBalancePaise: 5_00_000_00, openingDate: '2026-10-01', pdfPasswordEnc: b.fmt === 'pdf_locked' ? encryptSecret(AXIS_PASSWORD, process.env.ENCRYPTION_KEY!) : null })
          .returning();
        accounts[b.key] = a!.id;
      }
    });
    clients.push({ name: c.name, clientId: g.clientId, groupId: g.groupId, accounts });
    let n = 0;
    const capture = (v: Partial<typeof captures.$inferInsert> & { messageTs: Date }) =>
      withFirm(firmId, async (tx) => (await tx.insert(captures).values({ firmId, clientId: g.clientId, clientGroupId: g.groupId, waMessageId: `SB${ci}-${n++}-${randomUUID().slice(0, 6)}`, senderName: ['Suresh', 'Meena', 'Accounts'][n % 3], senderPhone: '+919876543210', rawMessage: { key: { id: 'seed' } }, status: 'received', ...v }).returning())[0]!);
    const dl = (buf: Buffer, mimetype: string) => async () => ({ base64: buf.toString('base64'), mimetype });

    const pngs = new Map<number, Buffer>();
    const stats = { shots: 0, texts: 0, bills: 0, other: 0 };
    type Item = (typeof plan.items)[number];
    /** Sends one planned item through the real pipeline; returns the capture id and the extract outcome. */
    const send = async (it: Item) => {
      if (it.kind === 'text') {
        const cap = await capture({ kind: 'text', textBody: it.body, messageTs: it.at, status: 'queued' });
        await parseTextCapture(firmId, cap.id);
        stats.texts++;
        return { id: cap.id, status: 'text' };
      }
      let png: Buffer;
      let mime = 'image/png';
      let doc: { name: string } | null = null;
      if (it.kind === 'shot') {
        if (it.resendOf != null) png = pngs.get(it.resendOf)!;
        else {
          const raw: ExtractionInput = {
            is_payment_screenshot: true,
            provider: (['gpay', 'phonepe', 'paytm', 'bank_app'] as const)[it.seed % 4]!,
            txn_status: 'success',
            amount: `₹${rupees(it.amount)}`,
            txn_datetime: upiTime(it.at),
            utr: it.utrDupOf ?? it.utr,
            upi_txn_id: null,
            payer: it.dir === 'out' ? { name: c.name, vpa: 'accounts@okhdfcbank', account_masked: it.ownMasked, bank: null } : { name: title(it.party), vpa: 'party@okaxis', account_masked: null, bank: null },
            payee: it.dir === 'out' ? { name: title(it.party), vpa: 'party@okicici', account_masked: null, bank: null } : { name: c.name, vpa: 'accounts@okhdfcbank', account_masked: it.ownMasked, bank: null },
            remarks: null,
            screenshot_perspective: it.dir === 'out' ? 'sender' : 'receiver',
            field_confidence: { amount: 0.99, utr: 0.98, txn_datetime: 0.97, payer: 0.95, payee: 0.95, txn_status: 0.99 },
            issues: [],
          };
          png = writeMockPng(raw, { seed: it.seed });
          pngs.set(it.seed, png);
        }
        stats.shots++;
      } else if (it.kind === 'bill') {
        if (it.pdf) {
          png = await writeMockPdf(it.raw, { title: 'TAX INVOICE', lines: [String(it.raw.bill?.merchant_name), `Invoice ${it.raw.bill?.bill_no}`, `Total ${it.raw.bill?.total_amount}`] });
          mime = 'application/pdf';
          doc = { name: `${it.raw.bill?.bill_no?.replace(/\W/g, '-')}.pdf` };
        } else png = writeMockPng(it.raw, { seed: it.seed });
        stats.bills++;
      } else {
        png = writeMockPng(otherRaw(), { seed: it.seed });
        stats.other++;
      }
      const cap = await capture({ messageTs: new Date(it.at.getTime() + 10 * 60_000), ...(doc ? { kind: 'document' as const, documentName: doc.name, documentMime: mime, mime } : {}) });
      await ingestMedia(firmId, cap.id, { download: dl(png, mime) });
      const out = await processExtract(firmId, cap.id, mock);
      return { id: cap.id, status: out.status };
    };

    // No-API-key scenario (§9): 3 screenshots + 2 bills (+ the statement photo below) arrive while the firm has no key.
    const deferred = new Set<number>();
    if (c.noKeyScenario) {
      const novShots = plan.items.map((it, i) => [it, i] as const).filter(([it]) => it.kind === 'shot' && it.at.getUTCMonth() === 10 && it.resendOf == null && it.utrDupOf == null);
      for (const [, i] of novShots.slice(-3)) deferred.add(i);
      const cashBills = plan.items.map((it, i) => [it, i] as const).filter(([it]) => it.kind === 'bill' && it.at.getUTCMonth() === 10 && it.raw.bill?.pay_mode_printed === 'cash');
      for (const [, i] of cashBills.slice(0, 2)) deferred.add(i);
    }
    for (const [i, it] of plan.items.entries()) if (!deferred.has(i)) await send(it);
    const held: string[] = [];
    if (deferred.size) {
      await withFirm(firmId, (tx) => tx.update(firms).set({ anthropicKeyEnc: null, anthropicKeyHint: null }).where(eq(firms.id, firmId)));
      say(`  ${c.name}: API key removed for the "no key" scenario`);
      for (const i of deferred) {
        const r = await send(plan.items[i]!);
        if (r.status === 'awaiting_key') held.push(`c:${r.id}`);
      }
    }
    say(`  ${c.name}: ${stats.shots} screenshots, ${stats.texts} text messages, ${stats.bills} bills/invoices, ${stats.other} other photo(s)`);

    // ---- statements
    const byBank = (bi: number) => plan.lines.filter((l) => l.bank === bi);
    for (const [bi, b] of c.banks.entries()) {
      const ls = byBank(bi);
      const opening = 5_00_000_00;
      const upload = async (buf: Buffer, fileName: string, mime: string, fileKind: 'csv' | 'xlsx' | 'pdf_text' | 'image', accountId: string | null) => {
        const id = randomUUID();
        const fileKey = keys.statement(firmId, id, fileName);
        await putObject(fileKey, buf, mime);
        await withFirm(firmId, (tx) => tx.insert(bankStatements).values({ id, firmId, clientId: g.clientId, bankName: b.name, fileKey, fileName, fileKind, source: 'upload', parseStatus: 'queued', bankAccountId: accountId }));
        return id;
      };
      const saveMapping = async (buf: Buffer, name: string) => {
        const parsed = await readStatement(buf, name);
        const headerRow = findHeaderRow(parsed.rows);
        const headers = parsed.rows[headerRow - 1]!.map((h) => h.trim());
        const dateFormat = detectDateFormat(parsed.rows.slice(headerRow).map((r) => r[0]!)) ?? 'DD/MM/YYYY';
        await withFirm(firmId, async (tx) => {
          const fp = headerFingerprint(headers);
          const [hit] = await tx.select().from(bankMappings).where(and(eq(bankMappings.firmId, firmId), eq(bankMappings.headerFingerprint, fp)));
          if (!hit) await tx.insert(bankMappings).values({ firmId, bankName: b.name, headerFingerprint: fp, columnMap: suggestMapping(headers), dateFormat, headerRow });
        });
      };
      const intake = async (id: string, label: string, withAi = true) => {
        const r = await statementIntake(firmId, id, withAi ? { statementExtractor: statementAi } : {});
        say(`  ${c.name} · ${b.name} XX${b.last4} · ${label}: ${r.status}${r.inserted != null ? ` (${r.inserted} lines, ${r.duplicates} duplicates skipped)` : ''}`);
        return r;
      };
      if (b.fmt === 'csv') {
        const buf = await sbiCsv(ls, opening);
        await saveMapping(buf, 'sbi.csv');
        await intake(await upload(buf, `${b.key}-oct-nov.csv`, 'text/csv', 'csv', accounts[b.key]!), 'CSV');
      } else if (b.fmt === 'xlsx') {
        const buf = await hdfcXlsx(ls, opening, b.last4);
        await saveMapping(buf, 'hdfc.xlsx');
        await intake(await upload(buf, `${b.key}-oct-nov.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'xlsx', accounts[b.key]!), 'XLSX');
      } else if (b.fmt === 'pdf' || b.fmt === 'pdf_locked') {
        const pdf = await makeStatementPdf({ bank: b.tmpl, accountNo: `0000123456${b.last4}`, ifsc: b.ifsc, holder: c.name.toUpperCase(), opening, lines: ls.map((l) => ({ date: l.at, narration: l.narration, ref: l.ref, debit: l.debit || undefined, credit: l.credit || undefined })), password: b.fmt === 'pdf_locked' ? AXIS_PASSWORD : undefined });
        await intake(await upload(pdf, `${b.key}-oct-nov.pdf`, 'application/pdf', 'pdf_text', null), b.fmt === 'pdf_locked' ? 'password-protected text PDF' : 'text PDF');
      } else {
        // Anand: a photo of the statement (AI, mock) for 1 Oct – 15 Nov, then a text PDF for November that overlaps.
        const cut = Date.UTC(2026, 10, 15, 18, 30);
        const first = ls.filter((l) => l.at.getTime() < cut);
        const nov = ls.filter((l) => l.at.getTime() >= Date.UTC(2026, 9, 31, 18, 30));
        const novOpening = opening + ls.filter((l) => l.at.getTime() < Date.UTC(2026, 9, 31, 18, 30)).reduce((s, l) => s + l.credit - l.debit, 0);
        const imgId = await upload(mockImageStatement(first, opening, b), `${b.key}-photo.png`, 'image/png', 'image', null);
        if (c.noKeyScenario) {
          const r = await intake(imgId, 'statement photo (no API key yet)', false);
          if (r.status === 'awaiting_key') held.push(`t:${imgId}`);
        } else await intake(imgId, 'statement photo (AI)');
        const pdf = await makeStatementPdf({ bank: 'hdfc', accountNo: `0000123456${b.last4}`, ifsc: b.ifsc, holder: c.name.toUpperCase(), opening: novOpening, lines: nov.map((l) => ({ date: l.at, narration: l.narration, ref: l.ref, debit: l.debit || undefined, credit: l.credit || undefined })) });
        const pdfId = await upload(pdf, `${b.key}-nov.pdf`, 'application/pdf', 'pdf_text', null);
        if (c.noKeyScenario) {
          // Held items are counted, then a key is saved: everything held is released and read.
          const count = async () =>
            withFirm(firmId, async (tx) => ({
              captures: (await tx.select({ id: captures.id }).from(captures).where(and(eq(captures.clientId, g.clientId), eq(captures.status, 'awaiting_key')))).length,
              statements: (await tx.select({ id: bankStatements.id }).from(bankStatements).where(and(eq(bankStatements.clientId, g.clientId), eq(bankStatements.parseStatus, 'awaiting_key')))).length,
            }));
          const before = await count();
          awaiting.before = before;
          say(`  ${c.name}: waiting for API key → ${before.captures} pictures, ${before.statements} statement`);
          await withFirm(firmId, async (tx) => {
            await tx.update(firms).set({ anthropicKeyEnc: keyEnc, anthropicKeyHint: 'demo' }).where(eq(firms.id, firmId));
            await releaseAwaitingKey(tx, firmId);
          });
          for (const h of held) {
            const [kind, id] = h.split(':') as [string, string];
            if (kind === 't') await intake(id, 'statement photo (after key saved)');
            else await processExtract(firmId, id, mock);
          }
          const after = await count();
          awaiting.after = after;
          say(`  ${c.name}: key saved → still waiting: ${after.captures} pictures, ${after.statements} statements`);
        }
        await intake(pdfId, 'text PDF for Nov (overlaps the photo)');
      }
    }
    await reconcile(firmId, { clientId: g.clientId });
  }
  return { clients, expected, log, awaiting };
}

/** Tally numbers as the engine computes them now, in the same shape as `expected`. */
export async function actualTally(firmId: string, seeded: SeededClient[]): Promise<Expected> {
  const out: Expected = {};
  for (const c of seeded) {
    out[c.name] = {};
    const filters: [string, string[]][] = [['all', []], ...Object.entries(c.accounts).map(([k, id]) => [k, [id]] as [string, string[]])];
    for (const [fk, ids] of filters) {
      out[c.name]![fk] = {};
      for (const [sk, [from, to]] of Object.entries(SCOPES)) {
        const { report } = await withFirm(firmId, (tx) => loadTallyReport(tx, firmId, { clientId: c.clientId, from, to, accountIds: ids }));
        const b = report.buckets;
        const lines = b.matched.length + b.missingProof.length + b.ignored.length;
        out[c.name]![fk]![sk] = { lines, ignored: b.ignored.length, matched: b.matched.length, missingProof: b.missingProof.length, proofNotInBank: b.proofNotInBank.length, coverage: Math.round(report.coverage.byCount * 10_000) / 10_000 };
      }
    }
  }
  return out;
}
