/**
 * pnpm --filter @ledgerlens/worker demo:whatsapp [company name]
 *
 * Shows the whole flow WITHOUT an AI key, in your own firm (DEMO_EMAIL, default demo@ledgerlens.test):
 *   3 demo payment screenshots (read by the built-in demo reader instead of AI)
 *   1 bill for one of those payments (merged into the same entry: one payment = one entry)
 *   4 WhatsApp text messages (read by rules — these never need AI)
 *   1 bank statement (CSV) for today → tally (matched / missing proof / proof not in bank)
 * Everything goes through the real processors (ingest → extract / text parser → statement intake → tally),
 * dated today. Run it again to add another set.
 */
import { randomUUID } from 'node:crypto';
import { detectDateFormat, findHeaderRow, headerFingerprint, MockExtractor, readStatement, suggestMapping } from '@ledgerlens/core';
import { billPng, receiptPng } from './demo-images';
import { billRaw } from '@ledgerlens/core/testutil';
import type { ExtractionInput } from '@ledgerlens/core/extraction/schema';
import { and, appDb, bankAccounts, bankMappings, bankStatements, captures, clientGroups, clients, closeAppDb, eq, like, system, user, withFirm } from '@ledgerlens/db';
import { ensureBankAccount, keys, loadTallyReport, putObject } from '@ledgerlens/server';
import { ingestMedia } from '../src/processors/ingest';
import { processExtract } from '../src/processors/extract';
import { parseTextCapture } from '../src/processors/parse-text';
import { statementIntake } from '../src/processors/statement-intake';
import { reconcile } from '../src/processors/reconcile';

process.env.LL_INLINE_PIPELINE = '1'; // a running worker must not race this script for the same jobs
const EMAIL = process.env.DEMO_EMAIL ?? 'demo@ledgerlens.test';
const args = process.argv.slice(2);
const RESET = args.includes('--reset');
const COMPANY = args.find((a) => !a.startsWith('--')) ?? 'Lens';
const mock = { primary: new MockExtractor({ modelName: 'demo-reader' }), fallback: new MockExtractor({ modelName: 'demo-reader' }) };

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const ist = (d: Date) => new Date(d.getTime() + 330 * 60_000);
const upiTime = (d: Date) => {
  const x = ist(d);
  const h = x.getUTCHours();
  return `${x.getUTCDate()} ${MON[x.getUTCMonth()]} ${x.getUTCFullYear()}, ${((h + 11) % 12) + 1}:${String(x.getUTCMinutes()).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
};
const ddmmyyyy = (d: Date) => {
  const x = ist(d);
  return `${String(x.getUTCDate()).padStart(2, '0')}/${String(x.getUTCMonth() + 1).padStart(2, '0')}/${x.getUTCFullYear()}`;
};
const sbiDate = (d: Date) => {
  const x = ist(d);
  return `${String(x.getUTCDate()).padStart(2, '0')} ${MON[x.getUTCMonth()]} ${x.getUTCFullYear()}`;
};
const rs = (p: number) => (p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

async function main() {
  const [u] = await appDb().select({ id: user.id }).from(user).where(eq(user.email, EMAIL));
  if (!u) throw new Error(`no user ${EMAIL}`);
  const [m] = await system.userMemberships(u.id);
  if (!m) throw new Error(`${EMAIL} has no firm`);
  const firmId = m.firm_id;
  const ctx = await withFirm(firmId, async (tx) => {
    const [c] = await tx.select().from(clients).where(and(eq(clients.firmId, firmId), eq(clients.name, COMPANY)));
    if (!c) return null;
    const [g] = await tx.select().from(clientGroups).where(and(eq(clientGroups.firmId, firmId), eq(clientGroups.clientId, c.id)));
    return g ? { clientId: c.id, groupId: g.id, groupName: g.groupName } : null;
  });
  if (!ctx) throw new Error(`company "${COMPANY}" with a WhatsApp group not found in ${EMAIL}'s firm`);
  console.log(`Firm of ${EMAIL} · company ${COMPANY} · group "${ctx.groupName}"\n`);
  if (RESET) {
    // Only rows this demo created: captures DEMO-* (their entries and proofs go with them) and sbi-demo-* statements.
    const gone = await withFirm(firmId, async (tx) => {
      const c = await tx.delete(captures).where(and(eq(captures.clientId, ctx.clientId), like(captures.waMessageId, 'DEMO-%'))).returning({ id: captures.id });
      const st = await tx.delete(bankStatements).where(and(eq(bankStatements.clientId, ctx.clientId), like(bankStatements.fileName, 'sbi-demo-%'))).returning({ id: bankStatements.id });
      return { c: c.length, st: st.length };
    });
    console.log(`--reset: removed ${gone.c} earlier demo messages/pictures and ${gone.st} demo statement(s)\n`);
  }

  const now = Date.now();
  const at = (minAgo: number) => new Date(now - minAgo * 60_000);
  const seed = Math.floor(now / 1000) % 1_000_000;
  const utr = (i: number) => `33${String(seed).padStart(6, '0')}${String(1000 + i)}`.slice(0, 12);
  const cap = (v: Partial<typeof captures.$inferInsert> & { messageTs: Date }) =>
    withFirm(firmId, async (tx) => (await tx.insert(captures).values({ firmId, clientId: ctx.clientId, clientGroupId: ctx.groupId, waMessageId: `DEMO-${randomUUID().slice(0, 12)}`, senderName: 'Demo sender', senderPhone: '+919876543210', rawMessage: { key: { id: 'demo' } }, status: 'received', ...v }).returning())[0]!);
  const dl = (buf: Buffer) => async () => ({ base64: buf.toString('base64'), mimetype: 'image/png' });

  // ---- 3 payment screenshots
  const shots = [
    { amount: 1_250_00, party: 'Kumar Yarns', dir: 'out' as const, when: at(90) },
    { amount: 3_400_00, party: 'Sri Ram Agencies', dir: 'out' as const, when: at(70) },
    { amount: 8_999_00, party: 'Velan Packaging', dir: 'in' as const, when: at(50) },
  ];
  for (const [i, s] of shots.entries()) {
    const raw: ExtractionInput = {
      is_payment_screenshot: true,
      provider: (['gpay', 'phonepe', 'paytm'] as const)[i]!,
      txn_status: 'success',
      amount: `₹${rs(s.amount)}`,
      txn_datetime: upiTime(s.when),
      utr: utr(i),
      upi_txn_id: null,
      payer: s.dir === 'out' ? { name: COMPANY, vpa: 'accounts@okhdfcbank', account_masked: 'XXXX1234', bank: 'SBI' } : { name: s.party, vpa: 'party@okaxis', account_masked: null, bank: null },
      payee: s.dir === 'out' ? { name: s.party, vpa: 'party@okicici', account_masked: null, bank: null } : { name: COMPANY, vpa: 'accounts@okhdfcbank', account_masked: 'XXXX1234', bank: 'SBI' },
      remarks: null,
      screenshot_perspective: s.dir === 'out' ? 'sender' : 'receiver',
      field_confidence: { amount: 0.99, utr: 0.98, txn_datetime: 0.97, payer: 0.95, payee: 0.95, txn_status: 0.99 },
      issues: [],
    };
    const c = await cap({ messageTs: new Date(s.when.getTime() + 2 * 60_000) });
    const png = await receiptPng({ app: (['gpay', 'phonepe', 'paytm'] as const)[i]!, amount: `₹${rs(s.amount)}`, direction: s.dir, party: s.party, partyVpa: `${s.party.toLowerCase().replace(/\W+/g, '')}@ok${['icici', 'axis', 'hdfcbank'][i]}`, self: COMPANY, selfBank: 'SBI ••1234', utr: utr(i), when: upiTime(s.when), data: raw });
    await ingestMedia(firmId, c.id, { download: dl(png) });
    const out = await processExtract(firmId, c.id, mock);
    console.log(`screenshot ${i + 1}: ₹${rs(s.amount)} ${s.dir === 'out' ? 'paid to' : 'received from'} ${s.party} → ${out.status}${'reviewState' in out ? ` (${out.reviewState})` : ''}`);
  }

  // ---- a bill for screenshot 2 (same amount, same day) → attached to the same entry
  const bill = billRaw({ merchant_name: 'Sri Ram Agencies', bill_no: `SRA/${seed % 1000}`, bill_date: ddmmyyyy(shots[1]!.when), total_amount: rs(shots[1]!.amount), totals_seen: [rs(shots[1]!.amount)], pay_mode_printed: 'upi' });
  const bc = await cap({ messageTs: new Date(shots[1]!.when.getTime() + 5 * 60_000) });
  const total = shots[1]!.amount;
  const sub0 = Math.round(total / 1.18);
  const billPic = await billPng({ shop: 'Sri Ram Agencies', gstin: '33ABCDE1234F1Z5', billNo: `SRA/${seed % 1000}`, date: ddmmyyyy(shots[1]!.when), items: [['Cotton yarn 40s (10 kg)', rs(Math.round(sub0 * 0.7))], ['Packing material', rs(sub0 - Math.round(sub0 * 0.7))]], subTotal: rs(sub0), gst: rs(total - sub0), total: rs(total), paidBy: 'UPI (PhonePe)', data: bill });
  await ingestMedia(firmId, bc.id, { download: dl(billPic) });
  const bo = await processExtract(firmId, bc.id, mock);
  console.log(`bill for ₹${rs(shots[1]!.amount)} (Sri Ram Agencies) → ${bo.status}${'action' in bo ? ` (${bo.action}: one entry, two proofs)` : ''}`);

  // ---- 4 WhatsApp text messages (rules only, no AI)
  const texts = ['tea 40 cash', 'paid 650 to Ravi gpay', 'recd 15000 from kumar traders neft', 'ok sir, will send tomorrow'];
  for (const [i, body] of texts.entries()) {
    const c = await cap({ kind: 'text', textBody: body, status: 'queued', messageTs: at(40 - i * 5) });
    const out = await parseTextCapture(firmId, c.id);
    console.log(`text "${body}" → ${out.status === 'entry' ? `entry (${out.reviewState})` : out.status === 'not_entry' ? 'normal chat (hidden)' : out.status}`);
  }

  // ---- bank statement (SBI CSV) for today: 2 screenshots + 2 texts are in the bank, 1 line has no proof,
  //      1 SMS charge (ignored). Screenshot 3 is NOT in this statement → "proof not in bank".
  const opening = 50_000_00;
  const lines = [
    { when: shots[0]!.when, narr: `UPI/DR/${utr(0)}/KUMAR YARNS`, ref: utr(0), dr: shots[0]!.amount, cr: 0 },
    { when: shots[1]!.when, narr: `UPI/DR/${utr(1)}/SRI RAM AGENCIES`, ref: utr(1), dr: shots[1]!.amount, cr: 0 },
    { when: at(35), narr: `UPI/DR/${utr(7)}/RAVI`, ref: utr(7), dr: 650_00, cr: 0 },
    { when: at(30), narr: `NEFT/N${seed}/KUMAR TRADERS`, ref: `N${seed}`, dr: 0, cr: 15_000_00 },
    { when: at(20), narr: `IMPS/P2A/${utr(8)}/UNKNOWN PAYEE`, ref: utr(8), dr: 2_100_00, cr: 0 },
    { when: at(10), narr: 'SMS CHGS QTR', ref: 'SMS', dr: 17_70, cr: 0 },
  ];
  let bal = opening;
  const csv = ['Txn Date,Value Date,Description,Ref No./Cheque No.,Debit,Credit,Balance'];
  for (const l of lines) {
    bal += l.cr - l.dr;
    csv.push([sbiDate(l.when), sbiDate(l.when), l.narr, l.ref, l.dr ? `"${rs(l.dr)}"` : '', l.cr ? `"${rs(l.cr)}"` : '', `"${rs(bal)}"`].join(','));
  }
  const buf = Buffer.from(csv.join('\n') + '\n');
  const parsed = await readStatement(buf, 'sbi.csv');
  const headerRow = findHeaderRow(parsed.rows);
  const headers = parsed.rows[headerRow - 1]!.map((h) => h.trim());
  const statementId = randomUUID();
  const fileKey = keys.statement(firmId, statementId, `sbi-demo-${seed}.csv`);
  await putObject(fileKey, buf, 'text/csv');
  const accountId = await withFirm(firmId, async (tx) => {
    const fp = headerFingerprint(headers);
    const [hit] = await tx.select().from(bankMappings).where(and(eq(bankMappings.firmId, firmId), eq(bankMappings.headerFingerprint, fp)));
    if (!hit) await tx.insert(bankMappings).values({ firmId, bankName: 'SBI', headerFingerprint: fp, columnMap: suggestMapping(headers), dateFormat: detectDateFormat(parsed.rows.slice(headerRow).map((r) => r[0]!)) ?? 'DD Mon YYYY', headerRow });
    const a = await ensureBankAccount(tx, { firmId, clientId: ctx.clientId, bankName: 'SBI', accountMasked: 'XX1234' });
    await tx.update(bankAccounts).set({ openingBalancePaise: opening }).where(and(eq(bankAccounts.id, a.id), eq(bankAccounts.openingBalancePaise, 0)));
    await tx.insert(bankStatements).values({ id: statementId, firmId, clientId: ctx.clientId, bankName: 'SBI', fileKey, fileName: `sbi-demo-${seed}.csv`, fileKind: 'csv', source: 'upload', parseStatus: 'queued', bankAccountId: a.id });
    return a.id;
  });
  const st = await statementIntake(firmId, statementId);
  console.log(`\nbank statement (SBI XX1234, ${lines.length} lines) → ${st.status}${st.inserted != null ? `, ${st.inserted} lines added` : ''}`);

  // ---- tally for today
  await reconcile(firmId, { clientId: ctx.clientId });
  const today = ist(new Date()).toISOString().slice(0, 10);
  const { report } = await withFirm(firmId, (tx) => loadTallyReport(tx, firmId, { clientId: ctx.clientId, from: today, to: today, accountIds: [accountId] }));
  const b = report.buckets;
  console.log(`\nTally for today (SBI XX1234):`);
  console.log(`  matched ${b.matched.length} · missing proof ${b.missingProof.length} · proof not in bank ${b.proofNotInBank.length} · ignored ${b.ignored.length} · cash entries ${b.cashEntries.length} · coverage ${Math.floor(report.coverage.byCount * 100)}%`);
  const base = (process.env.APP_URL ?? 'http://localhost:3000').replace(/\/$/, '');
  console.log(`\nOpen (logged in as ${EMAIL}):`);
  console.log(`  Ledger:       ${base}/ledger/${ctx.clientId}`);
  console.log(`  Bookkeeping:  ${base}/books/${ctx.clientId}`);
  console.log(`  Compare:      ${base}/books/${ctx.clientId}?tab=compare`);
  console.log(`  Photos:       ${base}/clients/${ctx.clientId}  → Photos tab`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => closeAppDb().then(() => process.exit()));
