import 'server-only';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { decryptSecret, encryptSecret, randomToken, safeEqual } from '@ledgerlens/core/crypto';
import { kanakkuYearStart, type KanakkuExpense, type KanakkuInvoice, type KanakkuPayment } from '@ledgerlens/core/kanakku';
import { and, bankAccounts, clients, desc, eq, inArray, isNotNull, isNull, kanakkuConnections, kanakkuRecords, ne, transactions, type Tx } from '@ledgerlens/db';
import { audit, enqueue, lockClient } from '@ledgerlens/server';
import { endKanakkuKey, KANAKKU_BUSY, kanakkuBusiness, KanakkuError, kanakkuSettings, openKey, sealKey, swapCode } from '@ledgerlens/server/kanakku';
import { linesInDoubt, type KanakkuRow } from '@ledgerlens/server/kanakku-records';
import { HttpError } from '../../shared/server/context';
import type { OwnerContext } from './owner';

/** User login: their Kanakku (the CRM), allowed once, then read every 15 minutes. All of it is off without the settings. */
const connOf = async (tx: Tx, o: OwnerContext) => (await tx.select().from(kanakkuConnections).where(and(eq(kanakkuConnections.firmId, o.firmId), eq(kanakkuConnections.clientId, o.clientId))))[0] ?? null;
const mine = (o: OwnerContext) => and(eq(kanakkuConnections.firmId, o.firmId), eq(kanakkuConnections.clientId, o.clientId));
const gstinOf = async (tx: Tx, o: OwnerContext) => (await tx.select({ g: clients.gstin }).from(clients).where(and(eq(clients.firmId, o.firmId), eq(clients.id, o.clientId))))[0]?.g?.trim().toUpperCase() || null;

export async function ownerKanakku(o: OwnerContext) {
  const s = kanakkuSettings();
  if (!s) return null;
  return o.db(async (tx) => {
    const c = await connOf(tx, o);
    const failed = c ? await tx.select({ error: kanakkuRecords.error }).from(kanakkuRecords)
      .where(and(eq(kanakkuRecords.firmId, o.firmId), eq(kanakkuRecords.clientId, o.clientId), eq(kanakkuRecords.businessId, c.businessId), isNotNull(kanakkuRecords.error))).orderBy(desc(kanakkuRecords.updatedAt)).limit(20) : [];
    return {
      address: s.url,
      status: c?.status ?? ('none' as const),
      business: c?.businessName ?? null,
      whatsappConnected: c?.whatsappConnected ?? false,
      lastFetchedAt: c?.lastFetchedAt?.toISOString() ?? null,
      lastError: c?.lastError ?? null,
      problems: failed.flatMap((f) => f.error ?? []),
      confirm: c?.status === 'confirm' ? { theirs: c.businessGstin, ours: await gstinOf(tx, o) } : null,
    };
  });
}
export type OwnerKanakku = Awaited<ReturnType<typeof ownerKanakku>>;

export const COOKIE = 'll_kanakku';
export const COOKIE_SECONDS = 600;
type Asked = { state: string; verifier: string; userId: string; clientId: string; back: 'settings' | 'start'; until: number };

/** Kanakku's address to allow it at, and what the browser keeps for its way back (sealed; ten minutes; this user only). */
export function startConnect(o: OwnerContext, back: Asked['back']) {
  const s = kanakkuSettings();
  if (!s) throw new HttpError(404, 'not found');
  const asked: Asked = { state: randomToken(), verifier: randomToken(48), userId: o.user.id, clientId: o.clientId, back, until: Date.now() + COOKIE_SECONDS * 1000 };
  const q = new URLSearchParams({ client_id: s.clientId, redirect_uri: s.redirectUri, state: asked.state, code_challenge: createHash('sha256').update(asked.verifier).digest('base64url'), code_challenge_method: 'S256' });
  return { url: `${s.url}/connect/capnero?${q}`, cookie: encryptSecret(JSON.stringify(asked), process.env.ENCRYPTION_KEY!) };
}
function openAsked(cookie: string | null): Asked | null {
  try {
    const a = JSON.parse(decryptSecret(cookie ?? '', process.env.ENCRYPTION_KEY!)) as Asked;
    return a.until > Date.now() ? a : null;
  } catch {
    return null;
  }
}
export const backTo = (cookie: string | null) => (openAsked(cookie)?.back === 'start' ? '/my/start' : '/my/settings');

export type ConnectResult = 'connected' | 'check' | 'cancelled' | 'again' | 'noanswer';
/** Back from Kanakku: the code is swapped here on the server, and the key is kept encrypted. */
export async function finishConnect(o: OwnerContext, q: URLSearchParams, cookie: string | null): Promise<ConnectResult> {
  const a = openAsked(cookie);
  if (!a || a.userId !== o.user.id || a.clientId !== o.clientId || !safeEqual(q.get('state') ?? '', a.state)) return 'again';
  if (q.get('error')) return q.get('error') === 'access_denied' ? 'cancelled' : 'again';
  const code = q.get('code');
  if (!code) return 'again';
  let got: Awaited<ReturnType<typeof swapCode>>;
  try {
    got = await swapCode(code, a.verifier);
  } catch (e) {
    if (!(e instanceof KanakkuError)) throw e;
    return e.code === 'invalid_grant' ? 'again' : 'noanswer';
  }
  const b = got.business;
  const status = await o.db(async (tx) => {
    const ours = await gstinOf(tx, o), had = await connOf(tx, o);
    const status = b.gstin && ours && b.gstin !== ours ? ('confirm' as const) : ('active' as const);
    // The same business again goes on from its first day, from the start: records taken before are known by their ids.
    const set = { businessId: b.id, businessName: b.name, businessGstin: b.gstin, keyEnc: sealKey(got.key), status, fromDate: had?.businessId === b.id ? had.fromDate : kanakkuYearStart(new Date()), cursor: null, whatsappConnected: b.whatsappConnected, lastError: null, retryAt: null, fails: 0, updatedAt: new Date() };
    await tx.insert(kanakkuConnections).values({ firmId: o.firmId, clientId: o.clientId, ...set }).onConflictDoUpdate({ target: kanakkuConnections.clientId, set });
    await audit(tx, { firmId: o.firmId, actorUserId: o.user.id, action: 'kanakku.connect', entity: 'client', entityId: o.clientId, meta: { status } });
    return status;
  });
  if (status === 'confirm') return 'check';
  await fetchSoon(o);
  return 'connected';
}

const fetchSoon = (o: OwnerContext) => enqueue('kanakku-sync', { firmId: o.firmId, clientId: o.clientId }, { jobId: `kanakku-now-${o.clientId}-${Math.floor(Date.now() / 5_000)}`, attempts: 1 });

export const actionSchema = z.object({ action: z.enum(['fetch', 'check', 'right', 'wrong', 'disconnect', 'everything']) });
/** The card's buttons. Returns a line to show, when there is something to say. */
export async function kanakkuAction(o: OwnerContext, action: z.infer<typeof actionSchema>['action']): Promise<string | null> {
  if (!kanakkuSettings()) throw new HttpError(404, 'not found');
  const c = await o.db((tx) => connOf(tx, o));
  if (!c || c.status === 'disconnected') throw new HttpError(409, 'Kanakku is not connected.');
  if (action === 'disconnect' || action === 'wrong') {
    const told = c.keyEnc ? await endKanakkuKey(openKey(c.keyEnc)).then(() => true, (e) => e instanceof KanakkuError && e.status === 401) : true;
    await o.db(async (tx) => {
      await tx.update(kanakkuConnections).set({ status: 'disconnected', keyEnc: null, cursor: null, lastError: null, retryAt: null, fails: 0, updatedAt: new Date() }).where(mine(o));
      await audit(tx, { firmId: o.firmId, actorUserId: o.user.id, action: 'kanakku.disconnect', entity: 'client', entityId: o.clientId, meta: { told } });
    });
    return told ? null : 'Disconnected here. Kanakku did not answer, so remove the connection in Kanakku’s settings too.';
  }
  if (action === 'right') {
    if (c.status !== 'confirm') return null;
    await o.db((tx) => tx.update(kanakkuConnections).set({ status: 'active', updatedAt: new Date() }).where(and(mine(o), eq(kanakkuConnections.status, 'confirm'))));
    await fetchSoon(o);
    return null;
  }
  if (c.status !== 'active' || !c.keyEnc) throw new HttpError(409, 'Reconnect Kanakku first.');
  if (action === 'check') {
    try {
      const b = await kanakkuBusiness(openKey(c.keyEnc));
      await o.db((tx) => tx.update(kanakkuConnections).set({ whatsappConnected: b.whatsappConnected, updatedAt: new Date() }).where(mine(o)));
      return b.whatsappConnected ? null : 'WhatsApp is not connected in Kanakku yet.';
    } catch (e) {
      if (!(e instanceof KanakkuError)) throw e;
      throw new HttpError(502, 'Kanakku did not answer. Try again in a minute.');
    }
  }
  if (c.lastError === KANAKKU_BUSY && c.retryAt && c.retryAt > new Date()) throw new HttpError(409, KANAKKU_BUSY);
  await o.db(async (tx) => {
    if (action === 'everything') {
      await lockClient(tx, o.clientId);
      await tx.delete(kanakkuRecords).where(and(eq(kanakkuRecords.firmId, o.firmId), eq(kanakkuRecords.clientId, o.clientId), eq(kanakkuRecords.state, 'removed_by_user')));
      await audit(tx, { firmId: o.firmId, actorUserId: o.user.id, action: 'kanakku.everything', entity: 'client', entityId: o.clientId });
    }
    await tx.update(kanakkuConnections).set({ retryAt: null, ...(action === 'everything' ? { cursor: null } : {}), updatedAt: new Date() }).where(mine(o));
  });
  await fetchSoon(o);
  return null;
}

/**
 * User logins made from the day in KANAKKU_REQUIRED_FROM work only while Kanakku is connected: the first time, and again
 * whenever it was disconnected (here or in Kanakku), only the Connect screen opens. WhatsApp is asked by Kanakku itself,
 * on the way back here. true = show that screen.
 */
export async function kanakkuGate(o: OwnerContext): Promise<boolean> {
  const from = process.env.KANAKKU_REQUIRED_FROM?.trim();
  if (!from || !kanakkuSettings() || o.firm.createdAt < new Date(`${from}T00:00:00+05:30`)) return false;
  return (await o.db((tx) => connOf(tx, o)))?.status !== 'active';
}

/** The key was ended at Kanakku's side: one line on Home and in the bell. */
export const kanakkuLost = async (o: OwnerContext) => (kanakkuSettings() ? (await o.db((tx) => connOf(tx, o)))?.status === 'reconnect' : false);

const rupees = (p: number) => `₹${(p / 100).toLocaleString('en-IN', { minimumFractionDigits: p % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
const day = (d: Date | string | null) => (d ? (typeof d === 'string' ? new Date(`${d}T12:00:00+05:30`) : d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }) : 'an unknown day');
type Txn = typeof transactions.$inferSelect;
const entryLine = (t: Txn) => [rupees(t.amountPaise ?? 0), t.partyName ?? t.payerName ?? t.payeeName, t.billNo && `No. ${t.billNo}`, day(t.txnAt)].filter(Boolean).join(' · ');

/** What a record is, in plain words. */
function said(r: KanakkuRow): string {
  const d = r.data as unknown as KanakkuInvoice | KanakkuPayment | KanakkuExpense;
  if (d.type === 'expense') return `Expense of ${rupees(d.amountPaise)} on ${day(d.date)}${d.categoryName ? ` (${d.categoryName})` : ''}`;
  if (d.type === 'payment') return `Payment of ${rupees(d.amountPaise)} from ${d.customer?.company ?? d.customer?.name ?? 'a customer'} on ${day(d.date)}`;
  return `${r.recordType === 'credit_note' ? 'Credit note' : 'Invoice'} ${d.number} of ${rupees(d.totalPaise)}`;
}

export interface KanakkuAsk {
  id: string; title: string; detail: string | null;
  choices: { value: string; label: string; main?: boolean }[];
  /** the question about how an invoice was paid needs a day, an amount and an account */
  paid?: { amountPaise: number; accounts: { id: string; label: string }[] };
}

async function waiting(tx: Tx, o: OwnerContext) {
  const rows = await tx.select().from(kanakkuRecords).where(and(eq(kanakkuRecords.firmId, o.firmId), eq(kanakkuRecords.clientId, o.clientId), isNotNull(kanakkuRecords.question), ne(kanakkuRecords.state, 'removed_by_user'))).orderBy(kanakkuRecords.createdAt).limit(200);
  return { rows, lines: await linesInDoubt(tx, o.firmId, o.clientId) };
}
/** The bank lines asked about with a Kanakku payment: not asked a second time as lines nobody explained. */
export async function kanakkuWaiting(o: OwnerContext): Promise<{ count: number; lineIds: string[] }> {
  if (!kanakkuSettings()) return { count: 0, lineIds: [] };
  const w = await o.db((tx) => waiting(tx, o));
  return { count: w.rows.length + w.lines.length, lineIds: [...new Set(w.lines.flatMap((l) => l.lines.map((x) => x.id)))] };
}

export async function kanakkuQuestions(o: OwnerContext): Promise<KanakkuAsk[]> {
  if (!kanakkuSettings()) return [];
  return o.db(async (tx) => {
    const w = await waiting(tx, o);
    if (!w.rows.length && !w.lines.length) return [];
    const ids = [...new Set(w.rows.flatMap((r) => [...(r.question?.entryIds ?? []), ...(r.transactionId ? [r.transactionId] : [])]))];
    const entries = new Map((ids.length ? await tx.select().from(transactions).where(and(eq(transactions.firmId, o.firmId), inArray(transactions.id, ids))) : []).map((t) => [t.id, t]));
    const invoiceIds = w.rows.filter((r) => r.recordType === 'invoice_paid').map((r) => r.recordId);
    const invoices = new Map((invoiceIds.length ? await tx.select().from(kanakkuRecords).where(and(eq(kanakkuRecords.firmId, o.firmId), eq(kanakkuRecords.clientId, o.clientId), eq(kanakkuRecords.recordType, 'invoice'), inArray(kanakkuRecords.recordId, invoiceIds))) : []).map((r) => [`${r.businessId}:${r.recordId}`, r]));
    const accounts = (await tx.select().from(bankAccounts).where(and(eq(bankAccounts.firmId, o.firmId), eq(bankAccounts.clientId, o.clientId), isNull(bankAccounts.archivedAt)))).map((a) => ({ id: a.id, label: a.kind === 'cash' ? 'Cash' : [a.nickname ?? a.bankName, a.last4 && `••${a.last4}`].filter(Boolean).join(' ') }));
    const hasBank = accounts.some((a) => a.label !== 'Cash');
    const out: KanakkuAsk[] = [];
    for (const r of w.rows) {
      const q = r.question!, t = entries.get(r.transactionId ?? q.entryIds?.[0] ?? '');
      const add = (title: string, detail: string | null, choices: KanakkuAsk['choices'], paid?: KanakkuAsk['paid']) => out.push({ id: r.id, title, detail, choices, ...(paid ? { paid } : {}) });
      const now = t ? `In your books: ${entryLine(t)}` : null;
      if (q.kind === 'paid') {
        const inv = invoices.get(`${r.businessId}:${r.recordId}`)?.data as unknown as KanakkuInvoice | undefined;
        if (inv) add(`Invoice ${inv.number} is marked paid. When and how was it paid?`, [customerOf(inv), rupees(inv.totalPaise)].filter(Boolean).join(' · '), [{ value: 'leave', label: 'Not paid yet' }], { amountPaise: inv.totalPaise, accounts: hasBank ? accounts : [...accounts, { id: 'bank', label: 'Bank' }] });
      } else if (q.kind === 'account') add(`${said(r)}: which account was it?`, 'Kanakku says “Other” for how it was paid.', accounts.map((a) => ({ value: `account:${a.id}`, label: a.label })));
      else if (q.kind === 'same') add(`${said(r)}: is it one of these, already in your books?`, null, [...(q.entryIds ?? []).flatMap((x) => { const e = entries.get(x); return e ? [{ value: `same:${x}`, label: `Yes: ${entryLine(e)}` }] : []; }), { value: 'different', label: 'No, it is another one' }]);
      else if (q.kind === 'invoice_amount') add(`${said(r)} is in your books with a different amount. Which is right?`, now, [{ value: 'kanakku', label: 'Kanakku is right', main: true }, { value: 'mine', label: 'My books are right' }]);
      else if (q.kind === 'changed') add(`${said(r)} was changed in Kanakku, and you had changed it here. Which is right?`, now, [{ value: 'kanakku', label: 'Kanakku is right', main: true }, { value: 'mine', label: 'My books are right' }]);
      else if (q.kind === 'linked_changed') add(`${said(r)} is now different in Kanakku from what you sent. Which is right?`, now, [{ value: 'kanakku', label: 'Kanakku is right', main: true }, { value: 'mine', label: 'My books are right' }]);
      else if (q.kind === 'cancel_changed' || q.kind === 'cancel_linked') add(`${said(r)} was removed in Kanakku. Remove it from your books too?`, now, [{ value: 'remove', label: 'Remove it', main: true }, { value: 'mine', label: 'Keep it' }]);
      else add(`${said(r)} is in a year that is closed in your books. Nothing was changed.`, 'Open that year again to take it in, then press Try again.', [{ value: 'again', label: 'Try again' }, { value: 'leave', label: 'Leave it as it is' }]);
    }
    for (const l of w.lines) out.push({
      id: l.row.id, title: `${rupees(l.t.amountPaise ?? 0)} ${l.t.direction === 'inflow' ? 'from' : 'to'} ${l.t.partyName ?? 'someone'} on ${day(l.t.txnAt)}: which line of your bank statement is it?`, detail: null,
      choices: [...l.lines.map((x) => ({ value: `line:${x.id}`, label: `${day(x.postedAt)} · ${x.narration.slice(0, 120)}` })), { value: 'noline', label: 'None of these' }],
    });
    return out;
  });
}
const customerOf = (i: KanakkuInvoice) => i.customer.company ?? i.customer.name;
