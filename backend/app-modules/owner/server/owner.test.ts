/**
 * User login: caption-required uploads, typed messages and answering Questions, on a real database.
 * Jobs go to the test Redis DB, so no worker reads them here.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { captures, clientDocuments, clients, closeAppDb, eq, firms, transactions, withFirm } from '@ledgerlens/db';
import { makeFirm } from '@ledgerlens/db/testkit';
import { insertEntry } from '@ledgerlens/server';
import { HttpError } from '../../shared/server/context';
import { ownerMessage, ownerUpload, prepareUploads, recentSends, type OwnerContext } from './owner';
import { answerQuestion, listQuestions, questionCount } from './questions';

let firmId: string;
let ownerId: string;
let clientId: string;

const ctx = () =>
  ({
    firmId,
    clientId,
    clientName: 'Meena Stores',
    user: { id: ownerId, name: 'Meena', email: 'meena@test.local' },
    role: 'owner',
    firm: { kind: 'user', settings: { max_amount_paise: 10_000_000_000 } },
    db: <T,>(fn: (tx: Parameters<Parameters<typeof withFirm>[1]>[0]) => Promise<T>) => withFirm(firmId, fn, { userId: ownerId }),
    can: () => true,
  }) as unknown as OwnerContext;

const file = (name: string, type: string, body = 'x') => new File([body], name, { type });
const status = (e: unknown) => (e instanceof HttpError ? e.status : 0);

beforeAll(async () => {
  ({ firmId, ownerId } = await makeFirm({ name: 'Meena Stores' }));
  clientId = await withFirm(firmId, async (tx) => {
    await tx.update(firms).set({ kind: 'user' }).where(eq(firms.id, firmId));
    const [c] = await tx.insert(clients).values({ firmId, name: 'Meena Stores' }).returning({ id: clients.id });
    return c!.id;
  });
});
afterAll(closeAppDb);

describe('prepareUploads (caption required)', () => {
  it('refuses the whole upload when any file has no caption', () => {
    const files = [file('bill.jpg', 'image/jpeg'), file('sales.csv', 'text/csv')];
    expect(() => prepareUploads(files, ['Rent to Ravi 5000', '   '])).toThrow(/caption for sales\.csv/);
    expect(() => prepareUploads(files, ['Rent'])).toThrow(/caption for every file/);
    try {
      prepareUploads(files, ['', 'x']);
    } catch (e) {
      expect(status(e)).toBe(400);
    }
  });
  it('refuses no files, empty files and too many files', () => {
    expect(() => prepareUploads([], [])).toThrow(/at least one file/);
    expect(() => prepareUploads([file('a.pdf', 'application/pdf', '')], ['a'])).toThrow(/empty/);
    const many = Array.from({ length: 31 }, (_, i) => file(`${i}.jpg`, 'image/jpeg'));
    expect(() => prepareUploads(many, many.map(() => 'c'))).toThrow(/Up to 30/);
  });
  it('accepts any file type; photos stay images, everything else is a document', () => {
    const items = prepareUploads(
      [file('pay.png', 'image/png'), file('stmt.xlsx', ''), file('notes.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'), file('old.xls', '')],
      [' GPay to Ravi ', 'SBI statement', 'Notes', 'Old sales'],
    );
    expect(items.map((i) => [i.isImage, i.mime, i.caption])).toEqual([
      [true, 'image/png', 'GPay to Ravi'],
      [false, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'SBI statement'],
      [false, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'Notes'],
      [false, 'application/vnd.ms-excel', 'Old sales'],
    ]);
  });
});

describe('ownerUpload / ownerMessage', () => {
  it('stores each file as a capture of the one client with its caption, read like a WhatsApp attachment', async () => {
    const items = prepareUploads([file('bill.jpg', 'image/jpeg', 'jpg'), file('sales.csv', 'text/csv', 'date,amount\n2026-12-01,500\n')], ['Tea shop bill 120', 'December sales']);
    const ids = await ownerUpload(ctx(), items);
    expect(ids).toHaveLength(2);
    const rows = await withFirm(firmId, (tx) => tx.select().from(captures).where(eq(captures.clientId, clientId)));
    const img = rows.find((r) => r.id === ids[0])!;
    const csv = rows.find((r) => r.id === ids[1])!;
    expect([img.kind, img.caption, img.status, img.clientGroupId]).toEqual(['image', 'Tea shop bill 120', 'received', null]);
    expect([csv.kind, csv.caption, csv.documentName, csv.documentMime]).toEqual(['document', 'December sales', 'sales.csv', 'text/csv']);
    expect((csv.rawMessage as { upload?: { key: string } }).upload?.key).toMatch(/\.upload\.csv$/);
  });

  it('a typed message becomes a text capture; a stated file password is hidden', async () => {
    const id = await ownerMessage(ctx(), 'paid Ravi 5000 cash for rent');
    const [r] = await withFirm(firmId, (tx) => tx.select().from(captures).where(eq(captures.id, id)));
    expect([r!.kind, r!.textBody, r!.status]).toEqual(['text', 'paid Ravi 5000 cash for rent', 'queued']);
    await expect(ownerMessage(ctx(), '   ')).rejects.toThrow(/Type a message/);
    const pid = await ownerMessage(ctx(), 'password MEENA0101');
    const [p] = await withFirm(firmId, (tx) => tx.select({ b: captures.textBody }).from(captures).where(eq(captures.id, pid)));
    expect(p!.b).not.toContain('MEENA0101');
  });

  it('lists the latest sends with a plain status', async () => {
    const list = await recentSends(ctx());
    expect(list.length).toBeGreaterThanOrEqual(3);
    expect(list.some((i) => i.what.includes('December sales') && i.status === 'Waiting')).toBe(true);
  });
  it('a file says Saved only when it was worked: waiting, not understood and entered files say so', async () => {
    const send = async (name: string, d: Record<string, unknown>) => {
      const [c] = await withFirm(firmId, (tx) => tx.insert(captures).values({ firmId, clientId, waMessageId: `F${Math.random()}`, messageTs: new Date(), status: 'not_payment', kind: 'document', documentName: name } as never).returning({ id: captures.id }));
      await withFirm(firmId, (tx) => tx.insert(clientDocuments).values({ firmId, clientId, captureId: c!.id, fileName: name, mime: 'x', bytes: 1, fileKey: name, sha256: name, ...d } as never));
      const r = (await recentSends(ctx())).find((i) => i.id === c!.id)!;
      return [r.status, r.failed, r.error, r.note];
    };
    expect((await send('a.xlsx', { status: 'reading' }))[0]).toBe('Reading');
    expect(await send('b.xlsx', { status: 'needs_check' })).toEqual(['Not entered', true, expect.stringMatching(/caption Sales or Purchase/), null]);
    expect(await send('c.xlsx', { status: 'sorted', result: { entries: 2, note: 'Sales register: 2 rows; sheet not read (another kind or layout): Purchase (no Date column)' } }))
      .toEqual(['Done', false, expect.any(String), '2 entries made · Purchase sheet not read: add Date, then upload it as its own file']);
    expect((await send('d.pdf', { status: 'sorted', result: { note: 'No AI key (Settings → API keys): invoices not read' } })).slice(0, 2)).toEqual(['Not entered', true]);
    expect((await send('e.pdf', { status: 'sorted', result: { filed: 'reconciled', entries: 0 } })).slice(0, 2)).toEqual(['Saved', false]);
    await withFirm(firmId, (tx) => tx.delete(clientDocuments).where(eq(clientDocuments.clientId, clientId)));
  });
  it('the Send page gets everything ever sent, Home only the latest 20', async () => {
    await withFirm(firmId, (tx) => tx.insert(captures).values(Array.from({ length: 25 }, (_, i) => ({ firmId, clientId, waMessageId: `OLD${i}-${Math.random()}`, messageTs: new Date(Date.UTC(2026, 0, 1, 0, i)), status: 'not_entry' as const, kind: 'text' as const, textBody: `old ${i}` }))));
    expect(await recentSends(ctx())).toHaveLength(20);
    const all = await recentSends(ctx(), null);
    expect(all.filter((i) => i.what.startsWith('old '))).toHaveLength(25);
    expect(all.at(-1)!.what).toBe('old 0');
  });
});

describe('Questions', () => {
  const entry = (amount: number) =>
    withFirm(firmId, async (tx) => {
      const [cap] = await tx.insert(captures).values({ firmId, clientId, waMessageId: `Q${Math.random()}`, messageTs: new Date(), status: 'extracted', kind: 'text', textBody: 'paid someone' }).returning({ id: captures.id });
      return insertEntry(
        tx,
        { firmId, clientId, captureId: cap!.id, source: 'text', amountPaise: amount, txnAt: new Date('2026-12-10T12:00:00+05:30'), direction: 'outflow', reviewState: 'needs_review', partyName: 'Ravi' },
        { captureId: cap!.id, kind: 'text' },
      );
    });

  it('confirming saves the corrections and approves; "not a real entry" rejects', async () => {
    const a = await entry(500_00);
    const b = await entry(700_00);
    expect(await questionCount(ctx())).toBe(2);
    expect((await listQuestions(ctx())).map((q) => q.id).sort()).toEqual([a, b].sort());
    await answerQuestion(ctx(), a, { action: 'confirm', amountPaise: 550_00, txnAt: '2026-12-10T06:30:00.000Z', direction: 'outflow', party: 'Ravi Kumar', narration: 'shop rent' });
    await answerQuestion(ctx(), b, { action: 'ignore' });
    const rows = await withFirm(firmId, (tx) => tx.select().from(transactions).where(eq(transactions.clientId, clientId)));
    const ra = rows.find((r) => r.id === a)!;
    expect([ra.reviewState, ra.amountPaise, ra.partyName, ra.narration]).toEqual(['approved', 550_00, 'Ravi Kumar', 'shop rent']);
    expect(rows.find((r) => r.id === b)!.reviewState).toBe('rejected');
    expect(await questionCount(ctx())).toBe(0);
    await expect(answerQuestion(ctx(), a, { action: 'ignore' })).rejects.toThrow(/already answered/);
  });

  it('asks about held entries and bank lines with no proof; a bank line needs who or what, and its amount is the bank\'s', async () => {
    const held = await entry(900_00);
    await withFirm(firmId, (tx) => tx.update(transactions).set({ validationFlags: ['LOW_CONF_FIELD'] }).where(eq(transactions.id, held)));
    const line = await withFirm(firmId, (tx) => insertEntry(tx, { firmId, clientId, source: 'statement', amountPaise: 118_00, txnAt: new Date('2026-12-11T12:00:00+05:30'), direction: 'outflow', reviewState: 'auto_approved', narration: 'UPI/DR/123/KUMAR' }, null));
    const list = await listQuestions(ctx());
    expect(list.map((q) => [q.id, q.bankLine])).toEqual([[held, null], [line, 'UPI/DR/123/KUMAR']]);
    expect(await questionCount(ctx())).toBe(2);
    await expect(answerQuestion(ctx(), line, { action: 'ignore' })).rejects.toThrow(/cannot be removed/);
    await expect(answerQuestion(ctx(), line, { action: 'confirm' })).rejects.toThrow(/what it was for/);
    await answerQuestion(ctx(), line, { action: 'confirm', amountPaise: 1_00, narration: 'tea' });
    const [t] = await withFirm(firmId, (tx) => tx.select().from(transactions).where(eq(transactions.id, line)));
    expect(t).toMatchObject({ reviewState: 'approved', amountPaise: 118_00, remarks: 'tea', narration: 'UPI/DR/123/KUMAR' });
    expect((await listQuestions(ctx())).map((q) => q.id)).toEqual([held]);
  });
});
