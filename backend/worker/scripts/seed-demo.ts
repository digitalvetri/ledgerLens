/**
 * Demo seed: a firm with 4 WhatsApp groups and a month of realistic UPI screenshots pushed through the REAL
 * pipeline (ingest-media → extract with the mock extractor), plus a bank statement reconciled against them.
 *
 *   pnpm --filter @ledgerlens/worker seed:demo
 *
 * Demo login (local/test only — override with DEMO_EMAIL / DEMO_PASSWORD):
 */
const DEMO_EMAIL = process.env.DEMO_EMAIL ?? 'demo@ledgerlens.test';
const DEMO_PASSWORD = process.env.DEMO_PASSWORD ?? 'demo-ledger-2026';

import { randomUUID } from 'node:crypto';
import { hash } from '@node-rs/argon2';
import sharp from 'sharp';
import { applyMapping, withLineHashes, encryptSecret, MockExtractor, readStatement, suggestMapping, findHeaderRow, headerFingerprint, detectDateFormat } from '@ledgerlens/core';
import { injectMockText } from '@ledgerlens/core/mockpng';
import type { ExtractionInput } from '@ledgerlens/core/extraction/schema';
import { sql } from 'drizzle-orm';
import { account, appDb, bankLines, bankMappings, bankStatements, captures, closeAppDb, eq, firms, system, user, withFirm } from '@ledgerlens/db';
import { makeGroup } from '@ledgerlens/db/testkit';
import { ensureBankAccount, keys, putObject } from '@ledgerlens/server';
import { ingestMedia } from '../src/processors/ingest';
import { processExtract } from '../src/processors/extract';
import { reconcile } from '../src/processors/reconcile';

const rnd = (() => {
  let s = 20261028;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
})();
const pick = <T,>(a: T[]) => a[Math.floor(rnd() * a.length)]!;

const PROVIDER_STYLE = {
  gpay: { name: 'Google Pay', color: '#1a73e8' },
  phonepe: { name: 'PhonePe', color: '#5f259f' },
  paytm: { name: 'Paytm', color: '#00baf2' },
  bhim: { name: 'BHIM', color: '#f37021' },
} as const;

function esc(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
}

/** Renders a phone-sized UPI receipt (what a client would screenshot). */
async function receipt(p: { provider: keyof typeof PROVIDER_STYLE; amount: string; payee: string; vpa: string; utr: string; when: string; status: string; dark: boolean; payer: string }) {
  const st = PROVIDER_STYLE[p.provider];
  const bg = p.dark ? '#121212' : '#ffffff';
  const fg = p.dark ? '#f1f1f1' : '#202124';
  const sub = p.dark ? '#a8a8a8' : '#5f6368';
  const ok = p.status === 'success';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="540" height="1080">
  <rect width="540" height="1080" fill="${bg}"/>
  <rect width="540" height="64" fill="${st.color}"/>
  <text x="24" y="42" font-family="Helvetica, Arial" font-size="24" font-weight="700" fill="#fff">${st.name}</text>
  <circle cx="270" cy="200" r="54" fill="${ok ? '#1e8e3e' : '#e37400'}"/>
  <path d="M243 200 l18 18 l36 -38" stroke="#fff" stroke-width="10" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
  <text x="270" y="310" text-anchor="middle" font-family="Helvetica, Arial" font-size="22" fill="${sub}">${ok ? 'Payment successful' : 'Payment pending'}</text>
  <text x="270" y="390" text-anchor="middle" font-family="Helvetica, Arial" font-size="58" font-weight="700" fill="${fg}">${esc(p.amount)}</text>
  <text x="270" y="450" text-anchor="middle" font-family="Helvetica, Arial" font-size="24" fill="${fg}">Paid to ${esc(p.payee)}</text>
  <text x="270" y="484" text-anchor="middle" font-family="Helvetica, Arial" font-size="20" fill="${sub}">${esc(p.vpa)}</text>
  <line x1="32" y1="540" x2="508" y2="540" stroke="${sub}" stroke-opacity=".3"/>
  <text x="32" y="590" font-family="Helvetica, Arial" font-size="20" fill="${sub}">UPI transaction ID</text>
  <text x="32" y="622" font-family="Menlo, monospace" font-size="24" fill="${fg}">${esc(p.utr)}</text>
  <text x="32" y="680" font-family="Helvetica, Arial" font-size="20" fill="${sub}">From</text>
  <text x="32" y="712" font-family="Helvetica, Arial" font-size="22" fill="${fg}">${esc(p.payer)} · HDFC Bank ••4421</text>
  <text x="32" y="770" font-family="Helvetica, Arial" font-size="20" fill="${sub}">${esc(p.when)}</text>
</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

const IST = (d: Date) => {
  const x = new Date(d.getTime() + 330 * 60_000);
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][x.getUTCMonth()];
  const h = x.getUTCHours();
  return `${x.getUTCDate()} ${mon} ${x.getUTCFullYear()}, ${((h + 11) % 12) + 1}:${String(x.getUTCMinutes()).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
};

async function main() {
  const db = appDb();
  const [existing] = await db.select().from(user).where(eq(user.email, DEMO_EMAIL));
  if (existing) {
    if (process.env.DEMO_RESET !== '1') {
      console.log(`demo user ${DEMO_EMAIL} already exists — set DEMO_RESET=1 to rebuild`);
      return;
    }
    // Reset runs as the owner role: deleting a whole firm is a platform operation, not a tenant one.
    const { createDb } = await import('@ledgerlens/db');
    const owner = createDb(process.env.DATABASE_ADMIN_URL!, { max: 1 });
    // Safety: never wipe a firm that is really in use (a connected WhatsApp number) unless explicitly forced.
    const [live] = (await owner.db.execute(sql`select count(*)::int as n from wa_connections w join memberships m on m.firm_id = w.firm_id where m.user_id = ${existing.id} and w.status = 'connected'`)) as unknown as { n: number }[];
    if ((live?.n ?? 0) > 0 && process.env.DEMO_RESET_FORCE !== '1') {
      await owner.close();
      console.log(`✗ ${DEMO_EMAIL}'s firm has a connected WhatsApp number — not deleting it. Set DEMO_RESET_FORCE=1 to wipe it anyway.`);
      return;
    }
    await owner.db.execute(sql`delete from firms where id in (select firm_id from memberships where user_id = ${existing.id})`);
    await owner.db.delete(user).where(eq(user.id, existing.id));
    await owner.close();
    console.log('previous demo firm removed');
  }
  const userId = randomUUID();
  await db.insert(user).values({ id: userId, name: 'Kavitha Sharma', email: DEMO_EMAIL, emailVerified: true });
  await db.insert(account).values({
    id: randomUUID(),
    accountId: userId,
    providerId: 'credential',
    userId,
    password: await hash(DEMO_PASSWORD, { algorithm: 2, memoryCost: 19456, timeCost: 2, parallelism: 1 }),
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  const firmId = await system.createFirm({ name: 'Sharma & Associates', slug: `sharma-${randomUUID().slice(0, 4)}`, userId });
  // Demo firm gets a placeholder AI key (EXTRACTOR=mock ignores its value). Real firms add theirs in Settings → API keys.
  await withFirm(firmId, (tx) => tx.update(firms).set({ onboardedAt: new Date(), gstin: '33AAACS1234K1Z5', anthropicKeyEnc: encryptSecret('sk-ant-demo-placeholder', process.env.ENCRYPTION_KEY!), anthropicKeyHint: 'demo' }).where(eq(firms.id, firmId)));

  const g1 = await makeGroup(firmId, { name: 'Ravi Textiles – Accounts', clientName: 'Ravi Textiles', botIsAdmin: true });
  const g2 = await makeGroup(firmId, { name: 'Kovai Traders Bookkeeping', clientName: 'Kovai Traders', connectionId: g1.connectionId });
  const g3 = await makeGroup(firmId, { name: 'Sri Murugan Stores', clientName: 'Sri Murugan Stores', connectionId: g1.connectionId });
  const g4 = await makeGroup(firmId, { name: 'Anand Hardware 🔧', clientName: 'Anand Hardware', connectionId: g1.connectionId });
  const groups = [g1, g1, g1, g2, g2, g3, g4];

  const payees = [
    ['Kumar Yarns', 'kumaryarns@okicici'],
    ['Sri Ram Agencies', 'sriram.agency@okaxis'],
    ['Anand Electricals', 'anandelec@ybl'],
    ['Lakshmi Transport', 'lakshmitpt@paytm'],
    ['Velan Packaging', 'velanpack@oksbi'],
    ['Murugan Fabrics', 'muruganfab@okhdfcbank'],
    ['TNEB Bill Desk', 'tnebbill@hdfcbank'],
  ] as const;
  const senders = [
    ['Suresh', '919876543210@s.whatsapp.net'],
    ['Meena', '919845012345@s.whatsapp.net'],
    ['Accounts Ravi', '187236548923@lid'],
  ] as const;
  const mock = { primary: new MockExtractor({ modelName: 'demo-reader' }), fallback: new MockExtractor({ modelName: 'demo-reader' }) };

  const now = Date.now();
  const made: { utr: string; amount: number; at: Date; clientId: string; good: boolean }[] = [];
  const N = Number(process.env.DEMO_CAPTURES ?? 64);
  for (let i = 0; i < N; i++) {
    const g = pick(groups);
    const [payee, vpa] = pick([...payees]);
    const [senderName, senderJid] = pick([...senders]);
    const provider = pick(['gpay', 'gpay', 'phonepe', 'phonepe', 'paytm', 'bhim'] as const);
    const rupees = pick([850, 1250, 3200, 4999, 12500, 18000, 2750.5, 640, 9300, 15600, 22450, 7800]);
    const amountStr = `₹${rupees.toLocaleString('en-IN', { minimumFractionDigits: rupees % 1 ? 2 : 0 })}`;
    const at = new Date(now - Math.floor(rnd() * 26 * 86400_000) - 3600_000);
    const msgTs = new Date(at.getTime() + Math.floor(rnd() * 20) * 60_000);
    const utr = `33${String(10 ** 9 + Math.floor(rnd() * 9 * 10 ** 9)).slice(0, 10)}`;
    // Scenario mix: mostly clean; some need review; a few duplicates and non-payment images.
    const roll = rnd();
    let raw: ExtractionInput | { default: ExtractionInput; [m: string]: ExtractionInput };
    const base: ExtractionInput = {
      is_payment_screenshot: true,
      provider,
      txn_status: 'success',
      amount: amountStr,
      txn_datetime: IST(at),
      utr,
      upi_txn_id: null,
      payer: { name: g === g1 ? 'Ravi Textiles' : 'Kovai Traders', vpa: null, account_masked: 'XXXX4421', bank: 'HDFC Bank' },
      payee: { name: payee, vpa, account_masked: null, bank: null },
      remarks: rnd() < 0.5 ? `Inv ${2200 + i}` : null,
      screenshot_perspective: 'sender',
      field_confidence: { amount: 0.99, utr: 0.97, txn_datetime: 0.96, payer: 0.92, payee: 0.93, txn_status: 0.99 },
      issues: [],
    };
    let good = true;
    let status = 'success';
    if (roll < 0.08) {
      raw = { default: { ...base, utr: utr.slice(0, 11), field_confidence: { ...base.field_confidence, utr: 0.71 } } };
      good = false;
    } else if (roll < 0.13) {
      raw = { ...base, txn_status: 'pending', field_confidence: { ...base.field_confidence, txn_status: 0.95 } };
      status = 'pending';
      good = false;
    } else if (roll < 0.17) {
      raw = { ...base, issues: ['cropped'], field_confidence: { ...base.field_confidence, amount: 0.62 } };
      good = false;
    } else if (roll < 0.2) {
      raw = { default: { ...base, utr: null, field_confidence: { ...base.field_confidence, utr: 0.3 } }, 'claude-sonnet-5-5': base };
    } else if (roll < 0.23) {
      raw = { ...base, is_payment_screenshot: false };
      good = false;
    } else raw = base;

    const png = injectMockText(await receipt({ provider: provider as keyof typeof PROVIDER_STYLE, amount: amountStr, payee, vpa, utr, when: IST(at), status, dark: rnd() < 0.25, payer: base.payer?.name ?? '' }), JSON.stringify(raw));
    const [cap] = await withFirm(firmId, (tx) =>
      tx
        .insert(captures)
        .values({
          firmId,
          clientId: g.clientId,
          clientGroupId: g.groupId,
          waMessageId: `3EB0${randomUUID().replace(/-/g, '').slice(0, 16).toUpperCase()}`,
          senderJid,
          senderPhone: senderJid.endsWith('@s.whatsapp.net') ? `+${senderJid.split('@')[0]}` : null,
          senderName,
          messageTs: msgTs,
          caption: base.remarks,
          rawMessage: { key: { id: 'seed', remoteJid: g.groupJid, fromMe: false, participant: senderJid } },
          status: 'received',
        })
        .returning(),
    );
    await ingestMedia(firmId, cap!.id, { download: async () => ({ base64: png.toString('base64'), mimetype: 'image/png' }) });
    await processExtract(firmId, cap!.id, mock);
    if (good) made.push({ utr, amount: Math.round(rupees * 100), at, clientId: g.clientId, good });
    // ~5%: the same screenshot is forwarded again
    if (rnd() < 0.05) {
      const [dup] = await withFirm(firmId, (tx) =>
        tx.insert(captures).values({ firmId, clientId: g.clientId, clientGroupId: g.groupId, waMessageId: `3EB0${randomUUID().slice(0, 12)}`, senderName: 'Meena', senderJid: senders[1][1], senderPhone: '+919845012345', messageTs: new Date(msgTs.getTime() + 3600_000), rawMessage: {}, status: 'received' }).returning(),
      );
      await ingestMedia(firmId, dup!.id, { download: async () => ({ base64: png.toString('base64'), mimetype: 'image/png' }) });
      await processExtract(firmId, dup!.id, mock);
    }
    process.stdout.write('.');
  }
  console.log(`\n${N} captures processed`);

  // Bank statement for Ravi Textiles (HDFC CSV): most screenshots present, two missing, three bank-only lines.
  const ravi = made.filter((m) => m.clientId === g1.clientId).sort((a, b) => a.at.getTime() - b.at.getTime());
  const inBank = ravi.slice(2);
  const fmt = (d: Date) => {
    const x = new Date(d.getTime() + 330 * 60_000);
    return `${String(x.getUTCDate()).padStart(2, '0')}/${String(x.getUTCMonth() + 1).padStart(2, '0')}/${String(x.getUTCFullYear()).slice(2)}`;
  };
  const rows = [
    'Date,Narration,Chq./Ref.No.,Value Dt,Withdrawal Amt.,Deposit Amt.,Closing Balance',
    ...inBank.map((m, i) => `${fmt(m.at)},UPI-${'VENDOR'}-${'vendor@okicici'}-ICIC0000123-${m.utr}-PAYMENT,0000${m.utr},${fmt(m.at)},${(m.amount / 100).toFixed(2)},,${(500000 - i * 1000).toFixed(2)}`),
    `${fmt(new Date(now - 5 * 86400_000))},UPI-SHREE GANESH-ganesh@ybl-YESB0000001-331298765432-SUPPLIES,0000331298765432,${fmt(new Date(now - 5 * 86400_000))},4500.00,,401000.00`,
    `${fmt(new Date(now - 9 * 86400_000))},NEFT DR-SBIN0001234-KAVERI LOGISTICS-NETBANK,N123456789,${fmt(new Date(now - 9 * 86400_000))},27500.00,,380000.00`,
    `${fmt(new Date(now - 12 * 86400_000))},UPI-CUSTOMER RECEIPT-cust@okaxis-UTIB0000001-331255551111-SALE,0000331255551111,${fmt(new Date(now - 12 * 86400_000))},,15000.00,395000.00`,
  ].join('\n');
  const buf = Buffer.from(rows);
  const parsed = await readStatement(buf, 'hdfc-oct.csv');
  const headerRow = findHeaderRow(parsed.rows);
  const headers = parsed.rows[headerRow - 1]!;
  const columnMap = suggestMapping(headers);
  const dateFormat = detectDateFormat(parsed.rows.slice(headerRow).map((r) => r[0]!)) ?? 'DD/MM/YY';
  const applied = applyMapping(parsed.rows, { columnMap, dateFormat, headerRow });
  await withFirm(firmId, async (tx) => {
    const [mp] = await tx.insert(bankMappings).values({ firmId, bankName: 'HDFC Bank', headerFingerprint: headerFingerprint(headers), columnMap, dateFormat, headerRow }).returning();
    const stmtId = randomUUID();
    const fileKey = keys.statement(firmId, stmtId, 'hdfc-oct.csv');
    await putObject(fileKey, buf, 'text/csv');
    const times = applied.lines.map((l) => l.postedAt.getTime());
    const acct = await ensureBankAccount(tx, { firmId, clientId: g1.clientId, bankName: 'HDFC Bank', accountMasked: 'XXXX4421' });
    await tx.insert(bankStatements).values({ id: stmtId, firmId, clientId: g1.clientId, bankName: 'HDFC Bank', accountMasked: 'XXXX4421', bankAccountId: acct.id, fileKind: 'csv', fileName: 'hdfc-oct.csv', periodStart: new Date(Math.min(...times)), periodEnd: new Date(Math.max(...times)), fileKey, mappingId: mp!.id, rowCount: applied.lines.length });
    await tx.insert(bankLines).values(withLineHashes(applied.lines, acct.id).map((l) => ({ ...l, firmId, statementId: stmtId, bankAccountId: acct.id })));
  });
  console.log('reconcile:', await reconcile(firmId, { clientId: g1.clientId }));
  console.log(`\nDemo ready → sign in at ${process.env.APP_URL}/sign-in as ${DEMO_EMAIL}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => closeAppDb().then(() => process.exit()));
