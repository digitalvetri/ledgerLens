/** Admin → User login: one account as the screens, the Excel file and the "Needs attention" list see it. Counts and status only. */
export type UserLoginRow = {
  firmId: string; business: string; userId: string | null; name: string; email: string; createdAt: string; lastActive: string | null;
  state: 'active' | 'blocked' | 'paused' | 'pending';
  sentTotal: number; sentMonth: number; readMonth: number; vouchers: number; failed: number; waiting: number; review: number;
  aiCostUsd: number; aiCostTotalUsd: number; kanakku: 'connected' | 'problem' | 'none';
};

export const DAY = 86_400_000;
export const QUIET_DAYS = 14;
/** High AI cost: at least this much this month, and over three times the average of the accounts that used AI. */
export const HIGH_COST_USD = 1;

export const STATE_LABEL = { active: 'Active', blocked: 'Blocked', paused: 'Reading paused', pending: 'No access' } as const;
export const STATE_TONE = { active: 'ok', blocked: 'bad', paused: 'warn', pending: 'bad' } as const;
export const KANAKKU_LABEL = { connected: 'Connected', problem: 'Problem', none: 'Not connected' } as const;
export const KANAKKU_TONE = { connected: 'ok', problem: 'bad', none: 'neutral' } as const;

export const usd = (n: number) => (n > 0 && n < 0.01 ? '< $0.01' : `$${n.toFixed(2)}`);
export const usedWithin = (r: UserLoginRow, days: number, now = Date.now()) => !!r.lastActive && now - new Date(r.lastActive).getTime() <= days * DAY;

export function attention(rows: UserLoginRow[], now = Date.now()) {
  const open = rows.filter((r) => r.state !== 'blocked');
  const paying = open.filter((r) => r.aiCostUsd > 0);
  const average = paying.length ? paying.reduce((s, r) => s + r.aiCostUsd, 0) / paying.length : 0;
  const started = (r: UserLoginRow) => r.sentTotal > 0 || r.vouchers > 0;
  return {
    failed: open.filter((r) => r.failed > 0).sort((a, b) => b.failed - a.failed),
    kanakku: open.filter((r) => r.kanakku === 'problem'),
    cost: open.filter((r) => r.aiCostUsd >= HIGH_COST_USD && r.aiCostUsd > average * 3).sort((a, b) => b.aiCostUsd - a.aiCostUsd),
    quiet: open.filter((r) => started(r) && !usedWithin(r, QUIET_DAYS, now)),
    // a day to get started before it counts
    never: open.filter((r) => !started(r) && now - new Date(r.createdAt).getTime() > DAY),
  };
}
