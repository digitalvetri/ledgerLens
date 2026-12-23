/**
 * Local load test of the processing path (no AI, no WhatsApp): F firms each send M text messages at once; every message is
 * read into an entry with the worker's concurrency, then each client's Books are posted, then the Ledger list is read.
 * Prints throughput and slowest times, then deletes everything it made.
 *   pnpm --filter @ledgerlens/worker exec tsx --env-file=../../.env scripts/load-pipeline.ts [firms=20] [messages=200] [concurrency=12]
 */
import { randomUUID } from 'node:crypto';
import { captures, closeAppDb, createDb, desc, eq, firms, inArray, sql, transactions, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { parseTextCapture } from '../src/processors/parse-text';
import { booksSync } from '../src/processors/books-sync';

const admin = createDb(process.env.DATABASE_ADMIN_URL!, { max: 2 });
const adminDb = () => admin.db;

const [F, M, C] = [Number(process.argv[2] ?? 20), Number(process.argv[3] ?? 200), Number(process.argv[4] ?? 12)];
const LINES = [
  (n: number) => `paid ${n} to Ravi for rent`,
  (n: number) => `received ${n} from Kumar`,
  (n: number) => `paid ${n} for diesel cash`,
  (n: number) => `salary ${n} to Arun`,
  (n: number) => `Kumar sent ${n} by gpay`,
];
const pct = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return Math.round(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] ?? 0); };
async function pool<T>(items: T[], n: number, fn: (t: T) => Promise<void>) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) await fn(items[i++]!); }));
}

const made: { firmId: string; clientId: string; groupId: string }[] = [];
const errors: string[] = [];
try {
  for (let f = 0; f < F; f++) {
    const { firmId } = await makeFirm({ name: `load ${f}` });
    const g = await makeGroup(firmId, { name: `load-${f}` });
    made.push({ firmId, clientId: g.clientId, groupId: g.groupId });
  }
  // Every firm's messages arrive at once.
  const jobs: { firmId: string; id: string }[] = [];
  const ts = new Date('2026-11-15T10:00:00+05:30');
  for (const m of made) {
    const rows = Array.from({ length: M }, (_, k) => ({
      firmId: m.firmId, clientId: m.clientId, clientGroupId: m.groupId, waMessageId: `LOAD${randomUUID().slice(0, 12)}`,
      messageTs: new Date(ts.getTime() + k * 60_000), kind: 'text' as const, textBody: LINES[k % LINES.length]!(1000 + k), status: 'queued' as const,
    }));
    const ids = await withFirm(m.firmId, (tx) => tx.insert(captures).values(rows).returning({ id: captures.id }));
    jobs.push(...ids.map((r) => ({ firmId: m.firmId, id: r.id })));
  }
  jobs.sort(() => Math.random() - 0.5); // firms interleaved, as in a real burst

  const readMs: number[] = [];
  let t0 = performance.now();
  await pool(jobs, C, async (j) => {
    const s = performance.now();
    try { await parseTextCapture(j.firmId, j.id); } catch (e) { errors.push(`read: ${(e as Error).message}`); }
    readMs.push(performance.now() - s);
  });
  const readSec = (performance.now() - t0) / 1000;

  const syncMs: number[] = [];
  t0 = performance.now();
  await pool(made, 4, async (m) => {
    const s = performance.now();
    try { await booksSync(m.firmId, m.clientId); } catch (e) { errors.push(`books: ${(e as Error).message}`); }
    syncMs.push(performance.now() - s);
  });
  const syncSec = (performance.now() - t0) / 1000;

  const listMs: number[] = [];
  for (const m of made) {
    const s = performance.now();
    await withFirm(m.firmId, (tx) => tx.select().from(transactions).where(eq(transactions.clientId, m.clientId)).orderBy(desc(transactions.txnAt)).limit(100));
    listMs.push(performance.now() - s);
  }
  const counted = await adminDb().execute(sql`select count(*)::int as n from transactions where firm_id in ${sql.raw(`(${made.map((m) => `'${m.firmId}'`).join(',')})`)}`);
  const n = (counted[0] as { n: number } | undefined)?.n ?? 0;

  console.log(JSON.stringify({
    firms: F, messagesEach: M, concurrency: C, messages: jobs.length, entries: n,
    read: { seconds: +readSec.toFixed(1), perSecond: +(jobs.length / readSec).toFixed(1), p50ms: pct(readMs, 50), p95ms: pct(readMs, 95), maxMs: pct(readMs, 100) },
    books: { seconds: +syncSec.toFixed(1), p50ms: pct(syncMs, 50), p95ms: pct(syncMs, 95), maxMs: pct(syncMs, 100) },
    ledgerList: { p50ms: pct(listMs, 50), maxMs: pct(listMs, 100) },
    errors: errors.length, firstErrors: [...new Set(errors)].slice(0, 5),
  }, null, 2));
} finally {
  if (made.length) await adminDb().delete(firms).where(inArray(firms.id, made.map((m) => m.firmId))).catch((e) => console.error('cleanup:', (e as Error).message));
  await admin.close();
  await closeAppDb();
  // books-sync opens a shared Redis connection that keeps the process alive.
  process.exit(errors.length ? 1 : 0);
}
