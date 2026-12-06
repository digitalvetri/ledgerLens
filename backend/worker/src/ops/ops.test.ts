/** Database self-care: data health check, backup retention selection, ops_runs bookkeeping. */
import { afterAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { bankAccounts, bankLines, bankStatements, closeAppDb, eq, opsRuns, transactions } from '@ledgerlens/db';
import { selectBackupsToPrune, redact, type BackupObject } from '@ledgerlens/db/backup';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { backupLight, healthLight, humanBytes } from '@ledgerlens/server/db-health';
import { runHealthChecks } from './health-check';
import { healthCheckJob } from './index';
import { closeOpsDb, finishRun, opsDb, startRun } from './runs';

afterAll(async () => {
  await closeOpsDb();
  await closeAppDb();
});

const day = (n: number) => new Date(Date.UTC(2026, 9, n, 0, 0, 0));

/** A firm with one client and one bank account (owner connection — plants rows the app would never write). */
async function firmWithAccount() {
  const { firmId } = await makeFirm();
  const g = await makeGroup(firmId);
  const db = opsDb();
  const [acct] = await db.insert(bankAccounts).values({ firmId, clientId: g.clientId, kind: 'bank', bankName: 'HDFC Bank', nickname: 'Ops test' }).returning();
  const stmt = async (bankAccountId: string | null) =>
    (await db.insert(bankStatements).values({ firmId, clientId: g.clientId, bankName: 'HDFC Bank', fileKey: `test/${randomUUID()}.csv`, bankAccountId, parseStatus: 'parsed', status: 'parsed' }).returning())[0]!;
  const line = async (statementId: string, v: { at: Date; debit?: number; credit?: number; balance?: number | null; narration?: string; matched?: string }) =>
    (
      await db
        .insert(bankLines)
        .values({
          firmId,
          statementId,
          postedAt: v.at,
          narration: v.narration ?? `UPI/${randomUUID().slice(0, 6)}`,
          debitPaise: v.debit ?? 0,
          creditPaise: v.credit ?? 0,
          balancePaise: v.balance ?? null,
          lineHash: randomUUID(),
          ...(v.matched ? { matchState: 'matched' as const, transactionId: v.matched } : {}),
        })
        .returning()
    )[0]!;
  return { firmId, clientId: g.clientId, accountId: acct!.id, db, stmt, line };
}

describe('health check', () => {
  it('finds planted problems in a fresh firm', async () => {
    const f = await firmWithAccount();
    const a = await f.stmt(f.accountId);
    await f.line(a.id, { at: day(1), credit: 100_000, balance: 100_000 });
    const matchedGone = await f.line(a.id, { at: day(2), debit: 100, balance: 99_900, matched: randomUUID() });
    const badBalance = await f.line(a.id, { at: day(3), credit: 50, balance: 12_345 }); // should be 99_950
    await f.line(a.id, { at: day(4), debit: 500, narration: 'UPI/ABC  Shop' });
    const dup = await f.line(a.id, { at: day(4), debit: 500, narration: 'upi/abc shop ' });
    const noAccount = await f.line((await f.stmt(null)).id, { at: day(5), debit: 10 });
    const [orphan] = await f.db.insert(transactions).values({ firmId: f.firmId, clientId: null, source: 'manual', shortId: randomUUID().slice(0, 8), amountPaise: 700, reviewState: 'approved' }).returning();
    // Rejected entries without a client are fine.
    await f.db.insert(transactions).values({ firmId: f.firmId, clientId: null, source: 'manual', shortId: randomUUID().slice(0, 8), amountPaise: 1, reviewState: 'rejected' });

    const checks = Object.fromEntries((await runHealthChecks(f.db, { firmId: f.firmId })).map((c) => [c.key, c]));
    expect(checks.bank_lines_without_account).toMatchObject({ count: 1, sampleIds: [noAccount.id] });
    expect(checks.matched_lines_missing_entry).toMatchObject({ count: 1, sampleIds: [matchedGone.id] });
    expect(checks.statements_balance_mismatch).toMatchObject({ count: 1, sampleIds: [a.id], notes: { [a.id]: badBalance.id } });
    expect(checks.duplicate_bank_lines).toMatchObject({ count: 1, sampleIds: [dup.id] }); // the later copy
    expect(checks.entries_without_client).toMatchObject({ count: 1, sampleIds: [orphan!.id] });
    expect(checks.proofs_missing_picture!.count).toBe(0);
    expect(checks.entries_missing_picture!.count).toBe(0);
    for (const c of Object.values(checks)) expect(c.label.length).toBeGreaterThan(5);
  });

  it('reports zero problems for a clean firm (same-day lines in any order still add up)', async () => {
    const f = await firmWithAccount();
    const a = await f.stmt(f.accountId);
    await f.line(a.id, { at: day(1), credit: 50_000, balance: 50_000 });
    // Two lines on the same day: the stored order is ambiguous, but a valid chain exists.
    await f.line(a.id, { at: day(2), debit: 2_000, balance: 46_000 });
    await f.line(a.id, { at: day(2), debit: 2_000, balance: 48_000 });
    await f.line(a.id, { at: day(3), credit: 1_000, balance: 47_000 });
    await f.db.insert(transactions).values({ firmId: f.firmId, clientId: f.clientId, source: 'manual', shortId: randomUUID().slice(0, 8), amountPaise: 700, reviewState: 'approved' });

    const checks = await runHealthChecks(f.db, { firmId: f.firmId });
    expect(checks).toHaveLength(7);
    expect(checks.filter((c) => c.count > 0)).toEqual([]);
  });

  it('records an ops_runs row (warning with details) for a scoped run', async () => {
    const f = await firmWithAccount();
    await f.line((await f.stmt(null)).id, { at: day(1), debit: 10 });
    const { run, checks } = await healthCheckJob('test', f.db, { firmId: f.firmId, alert: false });
    const [row] = await f.db.select().from(opsRuns).where(eq(opsRuns.id, run.id));
    expect(row).toMatchObject({ kind: 'health_check', status: 'warning', triggeredBy: 'test' });
    expect(row!.finishedAt).toBeInstanceOf(Date);
    const details = row!.details as { checks: { key: string; count: number }[]; firmId: string };
    expect(details.firmId).toBe(f.firmId);
    expect(details.checks.find((c) => c.key === 'bank_lines_without_account')?.count).toBe(1);
    expect(checks).toHaveLength(7);
  });
});

describe('ops_runs', () => {
  it('start → finish writes status, timing and a redacted error', async () => {
    const db = opsDb();
    const r = await startRun('backup', 'test', db);
    expect(r.status).toBe('running');
    const done = await finishRun(r.id, { status: 'failed', error: 'could not connect to postgres://ll_owner:s3cret@db:5432/ledgerlens' }, db);
    expect(done.status).toBe('failed');
    expect(done.error).not.toContain('s3cret');
    expect(done.finishedAt!.getTime()).toBeGreaterThanOrEqual(r.startedAt.getTime());
    await db.delete(opsRuns).where(eq(opsRuns.id, r.id));
  });
});

describe('backup retention', () => {
  const now = new Date('2026-12-02T20:30:00Z');
  const obj = (daysAgo: number): BackupObject => ({ key: `db/${daysAgo}.dump.enc`, lastModified: new Date(now.getTime() - daysAgo * 86_400_000), size: 1 });

  it('keeps the last 14 days and deletes older copies', () => {
    const all = [0, 1, 7, 13, 13.9, 14.1, 20, 45].map(obj);
    expect(selectBackupsToPrune(all, now, 14).map((o) => o.key)).toEqual(['db/14.1.dump.enc', 'db/20.dump.enc', 'db/45.dump.enc']);
  });

  it('never deletes the newest backup, even when it is old', () => {
    const all = [30, 40, 50].map(obj);
    expect(selectBackupsToPrune(all, now, 14).map((o) => o.key)).toEqual(['db/40.dump.enc', 'db/50.dump.enc']);
    expect(selectBackupsToPrune([], now, 14)).toEqual([]);
  });

  it('redacts credentials from messages', () => {
    expect(redact('pg_dump: postgres://ll_owner:pw@host/db failed; password=hunter2')).toBe('pg_dump: postgres://***@host/db failed; password=***');
  });
});

describe('traffic lights', () => {
  const now = new Date('2026-12-02T12:00:00Z');
  it('backup: green when ok and fresh, amber when stale or missing, red when failed or very old', () => {
    expect(backupLight({ status: 'ok', startedAt: new Date(now.getTime() - 3_600_000) }, now)).toBe('green');
    expect(backupLight({ status: 'ok', startedAt: new Date(now.getTime() - 30 * 3_600_000) }, now)).toBe('amber');
    expect(backupLight(null, now)).toBe('amber');
    expect(backupLight({ status: 'failed', startedAt: now }, now)).toBe('red');
    expect(backupLight({ status: 'ok', startedAt: new Date(now.getTime() - 50 * 3_600_000) }, now)).toBe('red');
  });
  it('health check: amber when problems were found', () => {
    expect(healthLight({ status: 'warning', startedAt: now }, now)).toBe('amber');
    expect(healthLight({ status: 'ok', startedAt: now }, now)).toBe('green');
  });
  it('formats sizes for people', () => {
    expect(humanBytes(512)).toBe('512 bytes');
    expect(humanBytes(5 * 1024 * 1024)).toBe('5.0 MB');
    expect(humanBytes(1536 * 1024 * 1024)).toBe('1.5 GB');
  });
});
