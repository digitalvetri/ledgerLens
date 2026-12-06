/* eslint-disable no-console -- CLI benchmark output */
/**
 * Gate 5.5: 100 groups × 500 rows → "Download all groups" ZIP; worker peak RSS must stay < 512 MB.
 *   pnpm --filter @ledgerlens/worker exec tsx src/exports/bench.ts
 */
process.loadEnvFile(new URL('../../../../.env', import.meta.url));

const { periodRange } = await import('@ledgerlens/core');
const { closeAppDb, exports: exportsTable, withFirm } = await import('@ledgerlens/db');
const { headObject } = await import('@ledgerlens/server');
const { buildExport } = await import('./build');
const { cleanupFirm, ownerDb, seedFirm } = await import('./seed');

const GROUPS = Number(process.env.BENCH_GROUPS ?? 100);
const ROWS = Number(process.env.BENCH_ROWS ?? 500);
const LIMIT_MB = 512;

const owner = ownerDb();
if (process.argv[2] === 'seed') {
  // Seeding runs in a child process so its memory does not pollute the build's RSS measurement.
  const seed = await seedFirm(owner.db, { groups: Array.from({ length: GROUPS }, (_, i) => ({ name: `Bench Group ${String(i).padStart(3, '0')}`, rows: ROWS })) });
  await owner.close();
  process.stdout.write(`SEED ${JSON.stringify(seed)}\n`);
  process.exit(0);
}
const t0 = Date.now();
const { execFileSync } = await import('node:child_process');
const out = execFileSync(process.execPath, [...process.execArgv, new URL(import.meta.url).pathname, 'seed'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const seed = JSON.parse(out.split('\n').find((l) => l.startsWith('SEED '))!.slice(5)) as { firmId: string; userId: string };
console.log(`seeded ${GROUPS} groups × ${ROWS} rows in ${((Date.now() - t0) / 1000).toFixed(1)}s (child process)`);

if (global.gc) global.gc();
const baseline = process.memoryUsage().rss;
let peak = baseline;
const sampler = setInterval(() => (peak = Math.max(peak, process.memoryUsage().rss)), 100);

const { start, end } = periodRange('2026-10');
const exportId = await withFirm(seed.firmId, async (tx) => {
  const [e] = await tx.insert(exportsTable).values({ firmId: seed.firmId, scope: 'all_groups', kind: 'zip', periodStart: start, periodEnd: end }).returning();
  return e!.id;
});
const t1 = Date.now();
const res = await buildExport(seed.firmId, exportId);
clearInterval(sampler);
peak = Math.max(peak, process.memoryUsage().rss);
const head = await headObject(res.fileKey);
const mb = (b: number) => (b / 1024 / 1024).toFixed(1);
console.log(`built ${res.fileName}: ${res.fileCount} group files, ${mb(Number(head?.ContentLength ?? 0))} MB zip, ${((Date.now() - t1) / 1000).toFixed(1)}s`);
console.log(`RSS baseline ${mb(baseline)} MB · peak ${mb(peak)} MB (limit ${LIMIT_MB} MB)`);

await cleanupFirm(owner.db, seed.firmId, seed.userId);
await owner.close();
await closeAppDb();
if (peak / 1024 / 1024 >= LIMIT_MB) {
  console.error('FAIL: peak RSS over limit');
  process.exit(1);
}
console.log('PASS');
process.exit(0);
