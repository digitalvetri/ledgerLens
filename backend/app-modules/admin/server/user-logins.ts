import 'server-only';
import { periodOf } from '@ledgerlens/core/dates';
import { bankStatements, captures, count, eq, firms, kanakkuConnections, kanakkuRecords, sql, system, usageCounters, withFirm, desc, type AdminUserLogin } from '@ledgerlens/db';
import type { AiCostMonth } from '../ai-cost-rows';
import { attention, DAY, usedWithin, type UserLoginRow } from '../user-login-rows';

/** Admin → User login data. Pages sit under the admin layout (requireSuperAdmin); API routes call apiSuperAdmin() themselves. */

const iso = (d: string | Date | null) => (d ? new Date(d).toISOString() : null);
const thisMonth = () => periodOf(new Date(), 'Asia/Kolkata');
const istDay = (d: Date | string) => new Date(new Date(d).getTime() + 330 * 60_000).toISOString().slice(0, 10);

const toRow = (r: AdminUserLogin): UserLoginRow => ({
  firmId: r.firm_id, business: r.business, userId: r.user_id, name: r.user_name ?? '—', email: r.email ?? '—',
  createdAt: iso(r.created_at)!, lastActive: iso(r.last_active),
  state: r.banned ? 'blocked' : r.firm_status !== 'active' ? 'paused' : r.approval && r.approval !== 'approved' ? 'pending' : 'active',
  sentTotal: r.sent_total, sentMonth: r.sent_month, readMonth: r.read_month, vouchers: r.vouchers, failed: r.failed, waiting: r.waiting, review: r.review,
  aiCostUsd: Number(r.ai_cost_micro_usd) / 1e6, aiCostTotalUsd: Number(r.ai_cost_total_micro_usd) / 1e6,
  kanakku: !r.kanakku_status || r.kanakku_status === 'disconnected' ? 'none' : r.kanakku_status !== 'active' || r.kanakku_error ? 'problem' : 'connected',
});

/** AI cost of every organization by month, in dollars. */
export async function loadAiCost(): Promise<{ thisMonth: string; rows: AiCostMonth[] }> {
  const usd = (n: number | string) => Number(n) / 1e6;
  const rows = (await system.adminAiCost()).map((r) => ({ firmId: r.firm_id, name: r.name, kind: r.kind === 'user' ? ('user' as const) : ('company' as const), period: r.period, files: r.files, total: usd(r.cost) }));
  return { thisMonth: thisMonth(), rows };
}

export const loadUserLogins = async () => (await system.adminUserLogins(thisMonth())).map(toRow);

export async function loadUserLoginDashboard() {
  const [rows, daily] = await Promise.all([loadUserLogins(), system.adminUserLoginsDaily(30)]);
  const now = Date.now();
  const today = istDay(new Date());
  const a = attention(rows, now);
  const sum = (k: 'sentMonth' | 'readMonth' | 'aiCostUsd' | 'vouchers') => rows.reduce((s, r) => s + r[k], 0);
  return {
    total: rows.length,
    blocked: rows.filter((r) => r.state === 'blocked').length,
    newToday: rows.filter((r) => istDay(r.createdAt) === today).length,
    newWeek: rows.filter((r) => now - new Date(r.createdAt).getTime() <= 7 * DAY).length,
    newMonth: rows.filter((r) => istDay(r.createdAt).slice(0, 7) === today.slice(0, 7)).length,
    active7: rows.filter((r) => usedWithin(r, 7, now)).length,
    active30: rows.filter((r) => usedWithin(r, 30, now)).length,
    sentMonth: sum('sentMonth'), readMonth: sum('readMonth'), costMonth: sum('aiCostUsd'), vouchers: sum('vouchers'),
    kanakku: rows.filter((r) => r.kanakku === 'connected').length,
    kanakkuProblem: a.kanakku.length,
    attention: { failed: a.failed.length, kanakku: a.kanakku.length, cost: a.cost.length, quiet: a.quiet.length, never: a.never.length },
    daily,
    top: rows.filter((r) => r.sentMonth > 0).sort((x, y) => y.sentMonth - x.sentMonth).slice(0, 5),
  };
}

/** A reason without what is in the user's books: amounts, numbers and anything in quotes are taken out. */
export const plainReason = (s: string | null) =>
  (s ?? 'No reason saved').replace(/["“][^"”]{0,200}["”]/g, '…').replace(/(?:₹|Rs\.?|INR)\s*[\d,.]*\d/gi, 'an amount').replace(/\d[\d,./-]{2,}/g, '…').slice(0, 160);

/** One User login: usage by month, what they sent and what went wrong. Null when it is not a User login. */
export async function loadUserLogin(firmId: string) {
  if (!/^[0-9a-f-]{36}$/.test(firmId)) return null;
  const [raw] = await system.adminUserLogins(thisMonth(), firmId);
  if (!raw) return null;
  const more = await withFirm(firmId, async (tx) => {
    const kinds = await tx.select({ kind: captures.kind, n: count() }).from(captures).where(eq(captures.firmId, firmId)).groupBy(captures.kind);
    const [st] = await tx.select({ n: count() }).from(bankStatements).where(eq(bankStatements.firmId, firmId));
    const errors = await tx.select({ error: captures.error, n: count() }).from(captures).where(sql`${captures.firmId} = ${firmId} and ${captures.status} = 'failed'`).groupBy(captures.error);
    const stErrors = await tx.select({ status: bankStatements.parseStatus, n: count() }).from(bankStatements)
      .where(sql`${bankStatements.firmId} = ${firmId} and ${bankStatements.parseStatus} in ('needs_mapping', 'needs_account', 'needs_password', 'awaiting_key', 'failed')`).groupBy(bankStatements.parseStatus);
    const usage = await tx.select().from(usageCounters).where(eq(usageCounters.firmId, firmId)).orderBy(desc(usageCounters.period)).limit(12);
    const sent = await tx.select({ period: sql<string>`to_char(${captures.createdAt} at time zone 'Asia/Kolkata', 'YYYY-MM')`, n: count() }).from(captures).where(eq(captures.firmId, firmId)).groupBy(sql`1`).orderBy(sql`1 desc`).limit(12);
    const [k] = await tx.select({ status: kanakkuConnections.status, last: kanakkuConnections.lastFetchedAt, error: kanakkuConnections.lastError }).from(kanakkuConnections).where(eq(kanakkuConnections.firmId, firmId));
    const kr = await tx.select({ state: kanakkuRecords.state, n: count() }).from(kanakkuRecords).where(eq(kanakkuRecords.firmId, firmId)).groupBy(kanakkuRecords.state);
    const [f] = await tx.select({ gstin: firms.gstin }).from(firms).where(eq(firms.id, firmId));
    return { kinds, statements: st?.n ?? 0, errors, stErrors, usage, sent, k, kr, hasGstin: !!f?.gstin };
  });
  const kind = (k: string) => more.kinds.find((x) => x.kind === k)?.n ?? 0;
  const reasons = new Map<string, number>();
  for (const e of more.errors) reasons.set(plainReason(e.error), (reasons.get(plainReason(e.error)) ?? 0) + e.n);
  const ST = { needs_mapping: 'Statement columns not understood', needs_account: 'Statement: which bank account is not known', needs_password: 'Statement is locked with a password', awaiting_key: 'Statement waiting for the AI key', failed: 'Statement could not be read' } as Record<string, string>;
  for (const s of more.stErrors) reasons.set(ST[s.status]!, (reasons.get(ST[s.status]!) ?? 0) + s.n);
  const periods = [...new Set([...more.usage.map((u) => u.period), ...more.sent.map((s) => s.period)])].sort().reverse().slice(0, 12);
  return {
    row: toRow(raw),
    hasGstin: more.hasGstin,
    sent: { photos: kind('image'), documents: kind('document'), messages: kind('text'), statements: more.statements },
    months: periods.map((p) => {
      const u = more.usage.find((x) => x.period === p);
      return { period: p, sent: more.sent.find((x) => x.period === p)?.n ?? 0, read: u?.capturesProcessed ?? 0, costUsd: (u?.aiCostMicroUsd ?? 0) / 1e6 };
    }),
    problems: [...reasons].map(([reason, n]) => ({ reason, n })).sort((a, b) => b.n - a.n),
    kanakku: more.k ? { status: more.k.status, lastFetched: iso(more.k.last), error: more.k.error ? plainReason(more.k.error) : null, taken: more.kr.filter((x) => x.state === 'taken' || x.state === 'linked').reduce((s, x) => s + x.n, 0), failed: more.kr.find((x) => x.state === 'failed')?.n ?? 0 } : null,
  };
}
