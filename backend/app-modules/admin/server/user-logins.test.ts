/** Admin → User login: counts per account, who needs attention, block / delete, and platform admins only. Real database. */
import { randomUUID } from 'node:crypto';
import ExcelJS from 'exceljs';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { appDb, captures, clients, closeAppDb, eq, firms, kanakkuConnections, system, usageCounters, withFirm } from '@ledgerlens/db';
import { makeFirm } from '@ledgerlens/db/testkit';
import { periodOf } from '@ledgerlens/core/dates';
import { HttpError } from '../../shared/server/context';

const m = vi.hoisted(() => ({ admin: vi.fn(), audit: vi.fn(), ban: vi.fn(), unban: vi.fn(), remove: vi.fn(), files: vi.fn() }));
vi.mock('./admin', () => ({ apiSuperAdmin: m.admin, platformAudit: m.audit, authHeaders: async () => new Headers(), ba: (p: unknown) => p }));
vi.mock('../../auth/server/auth', () => ({ auth: { api: { banUser: m.ban, unbanUser: m.unban, removeUser: m.remove } } }));
vi.mock('./delete-firm', () => ({ deleteFirmAndFiles: m.files }));
import { DELETE, POST } from './routes/api/admin/user-logins/[id]/route';
import { GET } from './routes/api/admin/user-logins/route';
import { attention, DAY, type UserLoginRow } from '../user-login-rows';
import { loadAdminUsers } from './admin-pages';
import { loadUserLogin, loadUserLoginDashboard, loadUserLogins, plainReason } from './user-logins';

const PERIOD = periodOf(new Date(), 'Asia/Kolkata');
async function business(kind: 'user' | 'firm', failed = 1) {
  const { firmId, ownerId } = await makeFirm({ name: `Admin test ${randomUUID().slice(0, 8)}` });
  const clientId = await withFirm(firmId, async (tx) => {
    await tx.update(firms).set({ kind }).where(eq(firms.id, firmId));
    const [cl] = await tx.insert(clients).values({ firmId, name: 'x' }).returning({ id: clients.id });
    const cap = (status: 'failed' | 'extracted', k: 'image' | 'document') => ({ firmId, clientId: cl!.id, waMessageId: randomUUID(), messageTs: new Date(), kind: k, status, error: status === 'failed' ? 'Balance ₹12,000 without a bank name' : null });
    await tx.insert(captures).values([cap('extracted', 'image'), cap('extracted', 'document'), ...Array.from({ length: failed }, () => cap('failed', 'image'))]);
    await tx.insert(usageCounters).values([{ firmId, period: PERIOD, capturesProcessed: 2, aiCostMicroUsd: 1_500_000 }, { firmId, period: '2020-01', capturesProcessed: 5, aiCostMicroUsd: 500_000 }]);
    return cl!.id;
  });
  return { firmId, ownerId, clientId };
}
const call = (fn: typeof POST, id: string, body: object) => fn(new Request('http://localhost/x', { method: 'POST', body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });

beforeEach(() => {
  vi.clearAllMocks();
  m.admin.mockResolvedValue({ user: { id: 'admin' } });
});
afterAll(closeAppDb);

describe('admin: User login accounts', () => {
  it('All logins tells User and Company logins apart, in the list and in the filter', async () => {
    const [u, company] = [await business('user'), await business('firm')];
    const list = async (f?: string) => (await loadAdminUsers(undefined, f)).rows;
    const all = await list();
    expect(all.find((r) => r.id === u.ownerId)).toMatchObject({ inUser: true, inCompany: false });
    expect(all.find((r) => r.id === company.ownerId)).toMatchObject({ inUser: false, inCompany: true });
    const [users, companies] = [(await list('user')).map((r) => r.id), (await list('company')).map((r) => r.id)];
    expect([users.includes(u.ownerId), users.includes(company.ownerId)]).toEqual([true, false]);
    expect([companies.includes(u.ownerId), companies.includes(company.ownerId)]).toEqual([false, true]);
  });

  it('counts each account on its own and leaves companies out', async () => {
    const [u, company] = [await business('user'), await business('firm')];
    const rows = await loadUserLogins();
    expect(rows.some((r) => r.firmId === company.firmId)).toBe(false);
    const r = rows.find((x) => x.firmId === u.firmId)!;
    expect(r).toMatchObject({ userId: u.ownerId, sentTotal: 3, sentMonth: 3, failed: 1, readMonth: 2, aiCostUsd: 1.5, aiCostTotalUsd: 2, kanakku: 'none', state: 'active' });
    expect(r.lastActive).not.toBeNull();
    expect(await loadUserLogin(company.firmId)).toBeNull();
    expect(await loadUserLogin('nonsense')).toBeNull();
  });

  it('shows one account by month and its problems without amounts', async () => {
    const u = await business('user', 2);
    const d = (await loadUserLogin(u.firmId))!;
    expect(d.sent).toEqual({ photos: 3, documents: 1, messages: 0, statements: 0 });
    expect(d.months).toEqual([{ period: PERIOD, sent: 4, read: 2, costUsd: 1.5 }, { period: '2020-01', sent: 0, read: 5, costUsd: 0.5 }]);
    expect(d.problems).toEqual([{ reason: 'Balance an amount without a bank name', n: 2 }]);
    expect(plainReason('Bill "Ravi Stores" no 88123 Rs. 4,500.50')).toBe('Bill … no … an amount');
  });

  it('says when Kanakku needs the user', async () => {
    const u = await business('user');
    await withFirm(u.firmId, (tx) => tx.insert(kanakkuConnections).values({ firmId: u.firmId, clientId: u.clientId, businessId: 'b', businessName: 'B', status: 'reconnect', fromDate: '2026-04-01' }));
    expect((await loadUserLogin(u.firmId))!.row.kanakku).toBe('problem');
    await withFirm(u.firmId, (tx) => tx.update(kanakkuConnections).set({ status: 'active' }).where(eq(kanakkuConnections.firmId, u.firmId)));
    expect((await loadUserLogin(u.firmId))!.row.kanakku).toBe('connected');
  });

  it('adds up on the dashboard: 30 days, today last', async () => {
    const before = await loadUserLoginDashboard();
    await business('user');
    const d = await loadUserLoginDashboard();
    expect([d.total - before.total, d.newToday - before.newToday, d.sentMonth - before.sentMonth]).toEqual([1, 1, 3]);
    expect(d.daily).toHaveLength(30);
    expect(d.daily.at(-1)!.accounts - before.daily.at(-1)!.accounts).toBe(1);
    expect(d.daily.at(-1)!.sent - before.daily.at(-1)!.sent).toBe(3);
  });

  it('picks who needs attention', () => {
    const now = Date.now();
    const row = (firmId: string, x: Partial<UserLoginRow>): UserLoginRow => ({ firmId, business: firmId, userId: firmId, name: '', email: '', createdAt: new Date(now - 60 * DAY).toISOString(), lastActive: new Date(now).toISOString(), state: 'active', sentTotal: 5, sentMonth: 5, readMonth: 5, vouchers: 1, failed: 0, waiting: 0, review: 0, aiCostUsd: 0.1, aiCostTotalUsd: 1, kanakku: 'none', ...x });
    const a = attention([
      row('ok', {}), row('b', {}), row('c', {}), row('d', {}), row('failed', { failed: 2 }), row('k', { kanakku: 'problem' }), row('cost', { aiCostUsd: 9 }), row('quiet', { lastActive: new Date(now - 20 * DAY).toISOString() }),
      row('never', { sentTotal: 0, vouchers: 0 }), row('fresh', { sentTotal: 0, vouchers: 0, createdAt: new Date(now).toISOString() }), row('blocked', { state: 'blocked', failed: 3 }),
    ], now);
    expect(Object.fromEntries(Object.entries(a).map(([k, v]) => [k, v.map((r) => r.firmId)]))).toEqual({ failed: ['failed'], kanakku: ['k'], cost: ['cost'], quiet: ['quiet'], never: ['never'] });
  });

  it('blocks and unblocks: sign-in and reading together', async () => {
    const u = await business('user');
    expect((await call(POST, u.firmId, { action: 'block', reason: 'test' })).status).toBe(200);
    expect(m.ban).toHaveBeenCalledWith(expect.objectContaining({ body: { userId: u.ownerId, banReason: 'test' } }));
    expect((await loadUserLogin(u.firmId))!.row.state).toBe('paused'); // the ban itself is mocked here; reading has stopped
    expect((await call(POST, u.firmId, { action: 'unblock' })).status).toBe(200);
    expect(m.unban).toHaveBeenCalled();
    expect((await loadUserLogin(u.firmId))!.row.state).toBe('active');
  });

  it('deletes only with the exact name, never a company or the admin’s own account', async () => {
    const [u, company] = [await business('user'), await business('firm')];
    const name = (await loadUserLogin(u.firmId))!.row.business;
    expect((await call(DELETE, u.firmId, { confirmName: 'wrong' })).status).toBe(400);
    expect((await call(DELETE, company.firmId, { confirmName: 'x' })).status).toBe(404);
    m.admin.mockResolvedValue({ user: { id: u.ownerId } });
    expect((await call(DELETE, u.firmId, { confirmName: name })).status).toBe(400);
    expect((await call(POST, u.firmId, { action: 'block' })).status).toBe(400);
    expect(m.files).not.toHaveBeenCalled();
    m.admin.mockResolvedValue({ user: { id: 'admin' } });
    expect((await call(DELETE, u.firmId, { confirmName: name })).status).toBe(200);
    expect(m.files).toHaveBeenCalledWith(u.firmId);
    expect(m.remove).toHaveBeenCalledWith(expect.objectContaining({ body: { userId: u.ownerId } }));
  });

  it('gives the Excel file to platform admins only', async () => {
    const u = await business('user');
    const r = await GET();
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await r.arrayBuffer());
    const names = (wb.worksheets[0]!.getColumn(1).values as string[]);
    expect(names).toContain((await loadUserLogin(u.firmId))!.row.business);
    m.admin.mockRejectedValue(new HttpError(404, 'not found'));
    expect((await GET()).status).toBe(404);
    expect((await call(POST, u.firmId, { action: 'block' })).status).toBe(404);
    expect((await call(DELETE, u.firmId, { confirmName: 'x' })).status).toBe(404);
    expect(m.ban).not.toHaveBeenCalled();
    expect(await system.firmExists(u.firmId, appDb())).toBe(true);
  });
});
