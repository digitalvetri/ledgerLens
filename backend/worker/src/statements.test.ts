/**
 * Gate 3 (Statements) — real Postgres (RLS), Redis and S3, mock / stubbed AI:
 * CSV mapping, text-PDF templates, account + password flows, overlap dedupe, bank-charge auto-ignore, AI statements,
 * balance validation and the awaiting_key → key saved → parsed path.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encryptSecret, headerFingerprint, findHeaderRow, readStatement } from '@ledgerlens/core';
import { wallClockToDate } from '@ledgerlens/core/dates';
import { makeStatementPdf } from '@ledgerlens/core/statement-pdf-make';
import { AnthropicStatementExtractor, MockStatementExtractor, writeMockStatementPng } from '@ledgerlens/core/statement-extractor';
import { RECORD_BANK_STATEMENT_TOOL, type StatementExtractionInput } from '@ledgerlens/core/extraction/statement-schema';
import type { MessagesClient } from '@ledgerlens/core/extractor';
import { and, bankAccounts, bankLines, bankMappings, bankStatements, captures, clients, closeAppDb, eq, firms, isNotNull, sql, withFirm } from '@ledgerlens/db';
import { makeFirm } from '@ledgerlens/db/testkit';
import { ensureBankAccount, keys, putObject, releaseAwaitingKey } from '@ledgerlens/server';
import { statementIntake } from './processors/statement-intake';

const FIX = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'core', 'fixtures', 'statements');
const fixture = (rel: string) => readFileSync(join(FIX, rel));
const ENC = () => process.env.ENCRYPTION_KEY!;
const mock = () => new MockStatementExtractor({ modelName: 'claude-sonnet-5-5' });

let firmId: string;

async function newClient(name: string) {
  return withFirm(firmId, async (tx) => (await tx.insert(clients).values({ firmId, name }).returning({ id: clients.id }))[0]!.id);
}
async function newAccount(clientId: string, bankName: string, last4: string | null, extra: Partial<typeof bankAccounts.$inferInsert> = {}) {
  return withFirm(firmId, async (tx) =>
    (await tx.insert(bankAccounts).values({ firmId, clientId, kind: 'bank', bankName, last4, accountMasked: last4 ? `XXXX${last4}` : null, ...extra }).returning({ id: bankAccounts.id }))[0]!.id,
  );
}
/** Stores the file in S3 and inserts a queued upload (what POST /api/statements/upload does). */
async function upload(clientId: string, buf: Buffer, fileName: string, f = firmId) {
  const id = randomUUID();
  const fileKey = keys.statement(f, id, fileName);
  await putObject(fileKey, buf, 'application/octet-stream');
  await withFirm(f, (tx) => tx.insert(bankStatements).values({ id, firmId: f, clientId, bankName: 'Unknown', fileKey, fileName, source: 'upload', parseStatus: 'queued', uploadedBy: 'test' }));
  return id;
}
const stmt = (id: string, f = firmId) => withFirm(f, async (tx) => (await tx.select().from(bankStatements).where(eq(bankStatements.id, id)))[0]!);
const linesOf = (id: string, f = firmId) => withFirm(f, (tx) => tx.select().from(bankLines).where(eq(bankLines.statementId, id)));
const linesOfAccount = (accountId: string) => withFirm(firmId, (tx) => tx.select().from(bankLines).where(eq(bankLines.bankAccountId, accountId)));

beforeAll(async () => {
  ({ firmId } = await makeFirm());
});
afterAll(() => closeAppDb());

describe('CSV / XLSX statements', () => {
  it('SBI CSV with a saved mapping → parsed onto the only SBI account', async () => {
    const clientId = await newClient('CSV Mapped');
    const acct = await newAccount(clientId, 'SBI', null);
    const buf = fixture('sbi.csv');
    const { rows } = await readStatement(buf, 'sbi.csv');
    const headerRow = findHeaderRow(rows);
    await withFirm(firmId, (tx) =>
      tx.insert(bankMappings).values({
        firmId,
        bankName: 'SBI',
        headerFingerprint: headerFingerprint(rows[headerRow - 1]!),
        columnMap: { date: 'Txn Date', narration: 'Description', ref: 'Ref No./Cheque No.', debit: 'Debit', credit: 'Credit', balance: 'Balance' },
        dateFormat: 'DD MMM YYYY',
        headerRow,
      }),
    );
    const id = await upload(clientId, buf, 'sbi.csv');
    const out = await statementIntake(firmId, id);
    expect(out).toMatchObject({ status: 'parsed', inserted: 3, duplicates: 0 });
    const s = await stmt(id);
    expect(s).toMatchObject({ parseStatus: 'parsed', fileKind: 'csv', bankAccountId: acct, rowCount: 3 });
    expect(s.mappingId).not.toBeNull();
    const lines = await linesOf(id);
    expect(lines.map((l) => l.debitPaise + l.creditPaise).sort((a, b) => a - b)).toEqual([320_000, 700_000, 1_250_000]);
    expect(lines.every((l) => l.bankAccountId === acct)).toBe(true);
  });

  it('CSV with a new layout whose running balance adds up → read by itself, opening marked, layout saved', async () => {
    const clientId = await newClient('CSV Auto');
    const acct = await newAccount(clientId, 'ICICI Bank', null);
    const id = await upload(clientId, fixture('icici.csv'), 'icici.csv');
    expect(await statementIntake(firmId, id)).toMatchObject({ status: 'parsed', inserted: 3 });
    // opening = first balance 1,20,800 + its withdrawal 3,200
    expect(await stmt(id)).toMatchObject({ parseStatus: 'parsed', fileKind: 'csv', bankAccountId: acct, openingBalancePaise: 12_400_000, closingBalancePaise: 11_830_000 });
    expect((await stmt(id)).mappingId).not.toBeNull();
  });

  it('CSV with a new layout whose balance does not add up → needs_mapping (nothing inserted)', async () => {
    const clientId = await newClient('CSV Unmapped');
    await newAccount(clientId, 'ICICI Bank', null);
    const bad = fixture('icici.csv').toString().replace('133300.00', '133900.00').replace('Balance (INR )', 'Bal Amt Odd (INR )');
    const id = await upload(clientId, Buffer.from(bad), 'icici-odd.csv');
    expect((await statementIntake(firmId, id)).status).toBe('needs_mapping');
    expect(await stmt(id)).toMatchObject({ parseStatus: 'needs_mapping', fileKind: 'csv' });
    expect(await linesOf(id)).toHaveLength(0);
  });
});

describe('text PDF templates', () => {
  let clientId: string;
  const accts: Record<string, string> = {};
  beforeAll(async () => {
    clientId = await newClient('Kovai Textile Traders');
    accts.sbi = await newAccount(clientId, 'SBI', '4417');
    accts.hdfc = await newAccount(clientId, 'HDFC Bank', '2290');
    accts.icici = await newAccount(clientId, 'ICICI Bank', '6081');
    accts.axis = await newAccount(clientId, 'Axis Bank', '5532');
    accts.generic = await newAccount(clientId, 'Indian Bank', '7719');
  });

  it.each(['sbi', 'hdfc', 'icici', 'axis', 'generic'])('%s.pdf → 13 lines on the account with the same last 4 digits', async (bank) => {
    const id = await upload(clientId, fixture(`pdf/${bank}.pdf`), `${bank}.pdf`);
    const out = await statementIntake(firmId, id);
    expect(out).toMatchObject({ status: 'parsed', inserted: 13, duplicates: 0 });
    const s = await stmt(id);
    expect(s).toMatchObject({ parseStatus: 'parsed', fileKind: 'pdf_text', bankAccountId: accts[bank], rowCount: 13, openingBalancePaise: 5_234_560, closingBalancePaise: 10_304_551 });
    expect(s.periodStart).not.toBeNull();
    expect(s.periodEnd!.getTime()).toBeGreaterThan(s.periodStart!.getTime());
  });

  it('bank charges, GST on charges, SMS charges and interest are auto-ignored with a reason', async () => {
    const lines = await linesOfAccount(accts.sbi!);
    const ignored = lines.filter((l) => l.matchState === 'ignored');
    expect(ignored.map((l) => l.ignoreReason).sort()).toEqual(['bank_charge', 'gst_on_charges', 'interest', 'sms_charge']);
    expect(lines.filter((l) => l.matchState === 'unmatched')).toHaveLength(9);
    expect(lines.filter((l) => l.matchState === 'unmatched').every((l) => l.ignoreReason === null)).toBe(true);
  });

  it('the same statement sent again inserts nothing (line_hash dedupe)', async () => {
    const before = (await linesOfAccount(accts.hdfc!)).length;
    const id = await upload(clientId, fixture('pdf/hdfc.pdf'), 'hdfc-again.pdf');
    expect(await statementIntake(firmId, id)).toMatchObject({ status: 'parsed', inserted: 0, duplicates: 13 });
    expect((await linesOfAccount(accts.hdfc!)).length).toBe(before);
  });
});

describe('overlapping statements', () => {
  it('a second statement overlapping the first only adds the new days', async () => {
    const clientId = await newClient('Overlap Client');
    const acct = await newAccount(clientId, 'HDFC Bank', '9981');
    const d = (day: number) => wallClockToDate('Asia/Kolkata', 2026, 10, day);
    const all = [
      { date: d(1), narration: 'UPI/CR/330100000001/A ONE/a@okhdfc', credit: 1_000_00 },
      { date: d(2), narration: 'CHQ PAID 000111', ref: '000111', debit: 250_50 },
      { date: d(3), narration: 'UPI/DR/330100000003/C THREE/c@ybl', debit: 120_00 },
      { date: d(4), narration: 'NEFT CR-RAVI TEXTILES', credit: 5_000_00 },
      { date: d(5), narration: 'UPI/DR/330100000005/E FIVE/e@okaxis', debit: 75_25 },
    ];
    const opening = 100_00;
    const spec = { bank: 'hdfc' as const, accountNo: '50100012349981', holder: 'OVERLAP CLIENT' };
    const first = await makeStatementPdf({ ...spec, opening, lines: all.slice(0, 3) });
    // second statement covers days 2–5: opening = balance after day 1
    const second = await makeStatementPdf({ ...spec, opening: opening + 1_000_00, lines: all.slice(1) });

    const a = await upload(clientId, first, 'hdfc-oct-a.pdf');
    expect(await statementIntake(firmId, a)).toMatchObject({ status: 'parsed', inserted: 3, duplicates: 0 });
    const b = await upload(clientId, second, 'hdfc-oct-b.pdf');
    expect(await statementIntake(firmId, b)).toMatchObject({ status: 'parsed', inserted: 2, duplicates: 2 });
    const lines = await linesOfAccount(acct);
    expect(lines).toHaveLength(5);
    expect(lines.map((l) => l.balancePaise)).toEqual(expect.arrayContaining([1_100_00, 849_50, 729_50, 5_729_50, 5_654_25]));
  });
});

describe('new bank accounts from statements', () => {
  it('bank + account number readable and no such account yet → account created automatically, statement read', async () => {
    const clientId = await newClient('Auto Account Co');
    const pdf = await fixture('pdf/sbi.pdf');
    const id = await upload(clientId, pdf, 'sbi.pdf');
    const r = await statementIntake(firmId, id);
    expect(r).toMatchObject({ status: 'parsed', inserted: 13 });
    const accts = await withFirm(firmId, (tx) => tx.select().from(bankAccounts).where(and(eq(bankAccounts.clientId, clientId), eq(bankAccounts.kind, 'bank'))));
    console.log('auto-created account:', accts.map((a) => `${a.bankName} ${a.accountMasked}`));
    expect(accts).toHaveLength(1);
    expect(accts[0]).toMatchObject({ bankName: 'SBI', last4: '4417' });
    expect(await stmt(id)).toMatchObject({ parseStatus: 'parsed', bankAccountId: accts[0]!.id });
  });

  it('same last 4 digits at another bank is a different account (City Union XX4417 ≠ SBI XX4417)', async () => {
    const clientId = await newClient('Two Banks Same Digits');
    const sbi = await withFirm(firmId, (tx) => ensureBankAccount(tx, { firmId, clientId, bankName: 'SBI', accountMasked: 'XX4417' }));
    const cub = await withFirm(firmId, (tx) => ensureBankAccount(tx, { firmId, clientId, bankName: 'City Union Bank', accountMasked: 'XX4417' }));
    expect(cub.created).toBe(true);
    expect(cub.id).not.toBe(sbi.id);
    const again = await withFirm(firmId, (tx) => ensureBankAccount(tx, { firmId, clientId, bankName: 'State Bank of India', accountMasked: 'XXXX4417' }));
    expect(again).toEqual({ id: sbi.id, created: false });
  });
});

describe('needs a human', () => {
  it('PDF with no matching account → needs_account (prefilled), choosing an account → parsed', async () => {
    const clientId = await newClient('No Account Yet');
    const id = await upload(clientId, fixture('pdf/generic.pdf'), 'generic.pdf');
    expect((await statementIntake(firmId, id)).status).toBe('needs_account');
    const s = await stmt(id);
    expect(s).toMatchObject({ parseStatus: 'needs_account', accountMasked: 'XX7719', bankAccountId: null });
    expect(await linesOf(id)).toHaveLength(0);

    // POST /api/statements/[id]/account { create: … } → ensureBankAccount + requeue
    const acct = await withFirm(firmId, async (tx) => {
      const a = await ensureBankAccount(tx, { firmId, clientId, bankName: 'Indian Bank', accountMasked: s.accountMasked });
      await tx.update(bankStatements).set({ bankAccountId: a.id, parseStatus: 'queued' }).where(eq(bankStatements.id, id));
      return a;
    });
    expect(acct.created).toBe(true);
    expect(await statementIntake(firmId, id)).toMatchObject({ status: 'parsed', inserted: 13 });
    expect(await stmt(id)).toMatchObject({ parseStatus: 'parsed', bankAccountId: acct.id });
  });

  it('password-protected PDF → needs_password; password saved (encrypted) on the account → parsed', async () => {
    const clientId = await newClient('Locked PDF Client');
    const acct = await newAccount(clientId, 'Axis Bank', '5532');
    const id = await upload(clientId, fixture('pdf/axis-locked.pdf'), 'axis-locked.pdf');
    expect((await statementIntake(firmId, id)).status).toBe('needs_password');
    expect((await stmt(id)).parseStatus).toBe('needs_password');

    // a wrong saved password keeps it at needs_password with a clear message
    await withFirm(firmId, (tx) => tx.update(bankAccounts).set({ pdfPasswordEnc: encryptSecret('wrong', ENC()) }).where(eq(bankAccounts.id, acct)));
    expect((await statementIntake(firmId, id)).status).toBe('needs_password');
    expect((await stmt(id)).parseError).toMatch(/saved password/);

    const enc = encryptSecret('kovai123', ENC());
    expect(enc).not.toContain('kovai123');
    await withFirm(firmId, async (tx) => {
      await tx.update(bankAccounts).set({ pdfPasswordEnc: enc }).where(eq(bankAccounts.id, acct));
      await tx.update(bankStatements).set({ parseStatus: 'queued' }).where(eq(bankStatements.id, id));
    });
    expect(await statementIntake(firmId, id)).toMatchObject({ status: 'parsed', inserted: 13 });
    expect(await stmt(id)).toMatchObject({ parseStatus: 'parsed', bankAccountId: acct });
  });
});

describe('a locked statement with its password in the WhatsApp caption', () => {
  const sent = async (name: string, caption: string) => {
    const clientId = await newClient(name);
    const acct = await newAccount(clientId, 'Axis Bank', '5532');
    const id = await upload(clientId, fixture('pdf/axis-locked.pdf'), 'locked.pdf');
    await withFirm(firmId, async (tx) => {
      const [c] = await tx.insert(captures).values({ firmId, clientId, waMessageId: randomUUID(), kind: 'document', messageTs: new Date(), rawMessage: {}, caption, status: 'statement' } as typeof captures.$inferInsert).returning({ id: captures.id });
      await tx.update(bankStatements).set({ captureId: c!.id }).where(eq(bankStatements.id, id));
    });
    return { id, acct };
  };
  it('opens it and reads every line', async () => {
    const { id, acct } = await sent('Caption Password', 'Bank statement password Kovai123');
    expect(await statementIntake(firmId, id)).toMatchObject({ status: 'parsed', inserted: 13 });
    expect(await stmt(id)).toMatchObject({ parseStatus: 'parsed', bankAccountId: acct });
  });
  it('a wrong one waits, saying so, without repeating the password', async () => {
    const { id } = await sent('Caption Wrong Password', 'password 998877');
    expect((await statementIntake(firmId, id)).status).toBe('needs_password');
    const s = await stmt(id);
    expect(s.parseError).toMatch(/password in the message/);
    expect(s.parseError).not.toContain('998877');
  });
});

const aiPayload = (over: Partial<StatementExtractionInput> = {}): StatementExtractionInput => ({
  bank_name: 'Canara Bank',
  account_masked: 'XXXXXX3344',
  period_from: '01/10/2026',
  period_to: '31/10/2026',
  opening_balance: '10,000.00',
  closing_balance: '12,300.00',
  lines: [
    { date: '02/10/2026', narration: 'UPI/CR/330200000001/RAVI/ravi@okicici', ref: null, debit: null, credit: '5,000.00', balance: '15,000.00' },
    { date: '05/10/2026', narration: 'UPI/DR/330200000002/KUMAR YARNS/ky@ybl', ref: null, debit: '2,500.00', credit: null, balance: '12,500.00' },
    { date: '31/10/2026', narration: 'SMS CHARGES OCT', ref: null, debit: '200.00', credit: null, balance: '12,300.00' },
  ],
  issues: [],
  ...over,
});

describe('AI statements (photos / scans)', () => {
  it('mock AI statement image → lines on the account matched by last 4', async () => {
    const clientId = await newClient('Passbook Photo');
    const acct = await newAccount(clientId, 'Canara Bank', '3344');
    const id = await upload(clientId, writeMockStatementPng(aiPayload(), { seed: 7 }), 'passbook.png');
    const out = await statementIntake(firmId, id, { statementExtractor: mock() });
    expect(out).toMatchObject({ status: 'parsed', inserted: 3 });
    const s = await stmt(id);
    expect(s).toMatchObject({ parseStatus: 'parsed', fileKind: 'image', bankAccountId: acct, openingBalancePaise: 1_000_000, closingBalancePaise: 1_230_000, modelUsed: 'claude-sonnet-5-5' });
    const lines = await linesOf(id);
    expect(lines.find((l) => l.creditPaise === 500_000)?.extractedUtr).toBe('330200000001');
    expect(lines.find((l) => l.debitPaise === 20_000)).toMatchObject({ matchState: 'ignored', ignoreReason: 'sms_charge' });
  });

  it('running balance that does not add up → failed with the row number', async () => {
    const clientId = await newClient('Bad Balance');
    await newAccount(clientId, 'Canara Bank', '3344');
    const bad = aiPayload();
    bad.lines![1] = { ...bad.lines![1]!, balance: '12,000.00' };
    const id = await upload(clientId, writeMockStatementPng(bad, { seed: 8 }), 'bad.png');
    const out = await statementIntake(firmId, id, { statementExtractor: mock() });
    expect(out.status).toBe('failed');
    const s = await stmt(id);
    expect(s.parseStatus).toBe('failed');
    expect(s.parseError).toMatch(/Running balance does not add up at row \d+/);
    expect(await linesOf(id)).toHaveLength(0);
  });

  it('firm without a key → awaiting_key; key saved releases it; stubbed Anthropic client → parsed', async () => {
    const { firmId: noKeyFirm } = await makeFirm({ anthropicKeyEnc: null });
    const clientId = await withFirm(noKeyFirm, async (tx) => (await tx.insert(clients).values({ firmId: noKeyFirm, name: 'No Key Client' }).returning({ id: clients.id }))[0]!.id);
    const acct = await withFirm(noKeyFirm, async (tx) => (await tx.insert(bankAccounts).values({ firmId: noKeyFirm, clientId, bankName: 'Canara Bank', last4: '3344' }).returning({ id: bankAccounts.id }))[0]!.id);
    const id = await upload(clientId, writeMockStatementPng(aiPayload(), { seed: 9 }), 'scan.png', noKeyFirm);

    expect((await statementIntake(noKeyFirm, id)).status).toBe('awaiting_key');
    expect((await stmt(id, noKeyFirm)).parseStatus).toBe('awaiting_key');

    // Settings → API keys: save the key, which releases held statements
    const released = await withFirm(noKeyFirm, async (tx) => {
      await tx.update(firms).set({ anthropicKeyEnc: encryptSecret('sk-ant-test-real', ENC()), anthropicKeyHint: 'real' }).where(eq(firms.id, noKeyFirm));
      return releaseAwaitingKey(tx, noKeyFirm);
    });
    expect(released).toBeGreaterThanOrEqual(1);
    expect((await stmt(id, noKeyFirm)).parseStatus).toBe('queued');

    const calls: unknown[] = [];
    const client: MessagesClient = {
      messages: {
        create: async (p) => {
          calls.push(p);
          return {
            id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5', stop_reason: 'tool_use', stop_sequence: null,
            content: [{ type: 'tool_use', id: 'tu_1', name: RECORD_BANK_STATEMENT_TOOL.name, input: aiPayload() }],
            usage: { input_tokens: 3000, output_tokens: 1200, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
          } as unknown as Awaited<ReturnType<MessagesClient['messages']['create']>>;
        },
      },
    };
    const ex = new AnthropicStatementExtractor('sk-test', 'claude-sonnet-5-5', { client });
    expect(await statementIntake(noKeyFirm, id, { statementExtractor: ex })).toMatchObject({ status: 'parsed', inserted: 3 });
    expect(calls).toHaveLength(1);
    expect(await stmt(id, noKeyFirm)).toMatchObject({ parseStatus: 'parsed', bankAccountId: acct, modelUsed: 'claude-sonnet-5-5' });
    expect(await linesOf(id, noKeyFirm)).toHaveLength(3);
  });
});

describe('ignore / undo (what POST /api/statements/lines/[id]/ignore does)', () => {
  it('a line marked "no proof needed" leaves missing proof, undo brings it back', async () => {
    const [line] = await withFirm(firmId, (tx) =>
      tx.select().from(bankLines).where(and(eq(bankLines.firmId, firmId), eq(bankLines.matchState, 'unmatched'), isNotNull(bankLines.bankAccountId))).limit(1),
    );
    await withFirm(firmId, (tx) => tx.update(bankLines).set({ ignoreReason: 'no_proof_needed', matchState: 'ignored' }).where(eq(bankLines.id, line!.id)));
    const [after] = await withFirm(firmId, (tx) => tx.select().from(bankLines).where(eq(bankLines.id, line!.id)));
    expect(after).toMatchObject({ matchState: 'ignored', ignoreReason: 'no_proof_needed' });
    await withFirm(firmId, (tx) =>
      tx.update(bankLines).set({ ignoreReason: null, matchState: 'unmatched' }).where(and(eq(bankLines.id, line!.id), sql`${bankLines.matchState} <> 'matched'`)),
    );
    const [undone] = await withFirm(firmId, (tx) => tx.select().from(bankLines).where(eq(bankLines.id, line!.id)));
    expect(undone).toMatchObject({ matchState: 'unmatched', ignoreReason: null });
  });
});
