/**
 * Restore test (§15 / Gate 9.2): fetch the newest backup, decrypt, pg_restore into a throwaway database, print row
 * counts side by side with production, then drop the throwaway database. The worker runs the same code weekly.
 *   pnpm --filter @ledgerlens/db restore-test
 * Needs a user that can create databases: RESTORE_SUPERUSER_URL (defaults to postgres:postgres locally).
 */
import { runRestoreTest } from '../src/backup';

const r = await runRestoreTest(process.env.DATABASE_ADMIN_URL!);
console.log(`restored ${r.key} (${r.bytes} bytes) into throwaway DB ${r.scratchDb} (now dropped) in ${r.durationMs} ms`);
console.log('table'.padEnd(20), 'production'.padStart(12), 'restored'.padStart(12));
for (const t of r.tables) console.log(t.table.padEnd(20), String(t.production).padStart(12), String(t.restored).padStart(12));
console.log(r.ok ? 'RESTORE TEST PASSED (counts may differ only by writes after the backup)' : 'RESTORE TEST FAILED');
process.exit(r.ok ? 0 : 1);
