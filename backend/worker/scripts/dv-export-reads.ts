/**
 * Saves an earlier (paid) Digital Vetri run's AI reads as the pack regression test's fixture, so that test runs the
 * real pipeline on the real files without paying for, or calling, the AI:
 *
 *   pnpm --filter @ledgerlens/worker exec tsx --env-file=../../.env scripts/dv-export-reads.ts --firm <firm uuid> --from <client uuid>[,<exception client uuid>]
 *
 * Writes src/__fixtures__/dv-saved-reads.json: every saved read of that client (sort, invoices, facts…) by the file's
 * content hash, and each scanned bank statement's saved reading (kept per upload, so looked up by its file). Reads
 * only. A test aid: the product never shares reads between clients.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bankStatements, documentReads, inArray, withFirm } from '@ledgerlens/db';
import { getObject } from '@ledgerlens/server';

const arg = (k: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : undefined; };
const from = arg('from')?.split(',').filter(Boolean) ?? [];
if (!from.length) throw new Error('--from <client uuid>[,<client uuid>] is required');
const out = join(dirname(fileURLToPath(import.meta.url)), '../src/__fixtures__/dv-saved-reads.json');

const firmId = arg('firm');
if (!firmId) throw new Error('--firm <firm uuid> is required');
const reads = await withFirm(firmId, (tx) => tx.select({ sha256: documentReads.sha256, kind: documentReads.kind, model: documentReads.model, result: documentReads.result })
  .from(documentReads).where(inArray(documentReads.clientId, from)));
const stmts = await withFirm(firmId, (tx) => tx.select({ fileKey: bankStatements.fileKey }).from(bankStatements).where(inArray(bankStatements.clientId, from)));
const statements: { sha256: string; parsed: unknown }[] = [];
for (const s of stmts) {
  try {
    const parsed = JSON.parse((await getObject(`${s.fileKey}.parsed.json`)).toString('utf8')) as unknown;
    statements.push({ sha256: createHash('sha256').update(await getObject(s.fileKey)).digest('hex'), parsed });
  } catch {
    /* read without the AI (text PDF / CSV): nothing saved, nothing needed */
  }
}
mkdirSync(dirname(out), { recursive: true });
// One read per file and kind (the same file in both clients was read the same way).
const seen = new Set<string>();
const sorted = reads.filter((r) => !seen.has(`${r.sha256}:${r.kind}`) && !!seen.add(`${r.sha256}:${r.kind}`)).sort((a, b) => a.sha256.localeCompare(b.sha256) || a.kind.localeCompare(b.kind));
writeFileSync(out, `${JSON.stringify({ from, reads: sorted, statements }, null, 0)}\n`);
console.log(`${sorted.length} reads and ${statements.length} statement readings → ${out}`);
process.exit(0);
