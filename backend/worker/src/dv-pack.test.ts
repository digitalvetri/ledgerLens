/**
 * Digital Vetri pack regression — the ACTUAL files of test-data/Digital-Vetri-Complete-Test-Pack, uploaded one by
 * one in the pack's submission order (masters + openings, then every other folder, then the duplicate tests; the
 * exception tests to their own client), each worked by the REAL pipeline exactly as the worker runs it (the same
 * processors per queue, the same job ids, retries), then judged by the same comparison as the acceptance run
 * (scripts/dv-compare.ts against expected.json) plus checks that must always hold.
 *
 * The AI is never called: reads come from an earlier paid run (src/__fixtures__/dv-saved-reads.json, made by
 * scripts/dv-export-reads.ts) and every AI address points at a closed local port, so a file without a saved read
 * fails ("Connection error") instead of being paid for — those files are listed, not hidden.
 *
 * Slow (the whole pack): runs only when the pack and the fixture are present and LL_DV_PACK=1.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Job } from 'bullmq';
import { encryptSecret } from '@ledgerlens/core/crypto';
import {
  bankStatements, clientDocuments, clients, closeAppDb, deCapturePostings, deVouchers, documentReads, eq, inArray, sql, transactions, withFirm, type Tx,
} from '@ledgerlens/db';
import { makeFirm } from '@ledgerlens/db/testkit';
import { getObject, putObject, queue, QUEUES, type QueueName } from '@ledgerlens/server';
import { sortDocument, sortedNotEntered } from './processors/documents';
import { enterDocument } from './processors/document-entries';
import { statementIntake } from './processors/statement-intake';
import { reconcile } from './processors/reconcile';
import { booksSync } from './processors/books-sync';
import { recheckPending } from './processors/doc-matching';
import { recordFinalFailure } from './processors/final-failure';
import { withLock } from './processors/read-once';
import { compareDv, type Expected } from '../scripts/dv-compare';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '../../..');
const PACK = join(root, 'test-data/Digital-Vetri-Complete-Test-Pack');
const EXPECTED = join(root, 'test-data/Digital-Vetri-Expected/expected.json');
const FIXTURE = join(here, '__fixtures__/dv-saved-reads.json');
const RUN = process.env.LL_DV_PACK === '1' && existsSync(PACK) && existsSync(EXPECTED) && existsSync(FIXTURE);

type Saved = { from: string[]; reads: { sha256: string; kind: string; model: string | null; result: Record<string, unknown> }[]; statements: { sha256: string; parsed: unknown }[] };
const DOCS = '@ledgerlens/modules/clients/server/documents';

let firmId = '', ownerId = '', clientId = '', exceptionClientId = '';
const failures: { queue: string; file: string; error: string }[] = [];
let exp: Expected;
let saved: Saved;

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const nameOf = (f: string) => relative(PACK, f).replace(/\//g, ' - ');

function packFiles(): string[] {
  const out: string[] = [];
  const walk = (d: string) => { for (const n of readdirSync(d).sort()) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else out.push(p); } };
  for (const d of readdirSync(PACK).sort()) if (/^\d\d_/.test(d)) walk(join(PACK, d));
  return out;
}

/** One job, as src/main.ts runs it. */
async function run(name: QueueName, data: Record<string, unknown>): Promise<unknown> {
  const f = data.firmId as string;
  switch (name) {
    case 'document-sort': {
      const id = data.documentId as string;
      const sorted = data.enter ? { status: 'sorted' as const } : await sortDocument(f, id);
      const resume = sorted.status === 'skipped' && (await sortedNotEntered(f, id));
      return sorted.status === 'sorted' || resume ? withLock(`enter:${id}`, 10 * 60_000, () => enterDocument(f, id)) : sorted;
    }
    case 'statement-intake': {
      // A scanned statement's reading saved by the earlier run (the product keeps it beside the upload).
      const [s] = await withFirm(f, (tx) => tx.select({ fileKey: bankStatements.fileKey }).from(bankStatements).where(eq(bankStatements.id, data.statementId as string)));
      if (s) {
        const h = sha(await getObject(s.fileKey));
        const got = saved.statements.find((x) => x.sha256 === h);
        if (got) await putObject(`${s.fileKey}.parsed.json`, Buffer.from(JSON.stringify(got.parsed)), 'application/json');
      }
      return statementIntake(f, data.statementId as string);
    }
    case 'reconcile': return reconcile(f, { clientId: data.clientId as string, statementId: data.statementId as string | undefined });
    case 'books-sync': return data.clientId ? booksSync(f, data.clientId as string) : null;
    case 'books-sweep': return data.clientId ? booksSync(f, data.clientId as string, 'books-sweep') : null;
    case 'document-recheck': return recheckPending(f, data.clientId as string, enterDocument);
    default: return null; // WhatsApp intake, e-mail, exports, usage: not part of Client Documents
  }
}

/** Work every queued job until none is left (retries as the worker would, without the waiting). */
async function drain(label: string) {
  const tries = new Map<string, number>();
  for (let guard = 0; guard < 5000; guard++) {
    let next: { q: QueueName; job: Job } | undefined;
    for (const q of Object.values(QUEUES) as QueueName[]) {
      const jobs = (await queue(q).getJobs(['waiting', 'delayed', 'prioritized'])).filter((j) => j && !j.repeatJobKey);
      const first = jobs.sort((a, b) => a.timestamp - b.timestamp)[0];
      if (first && (!next || first.timestamp < next.job.timestamp)) next = { q, job: first };
    }
    if (!next) return;
    const { q, job } = next;
    const data = job.data as Record<string, unknown>;
    await job.remove();
    const key = `${q}:${job.id}`;
    const n = (tries.get(key) ?? 0) + 1;
    tries.set(key, n);
    try {
      await run(q, data);
    } catch (err) {
      const msg = (err as Error).message;
      if (n < (job.opts.attempts ?? 1)) await queue(q).add(q, data as never, { ...job.opts, jobId: job.id, delay: 0 });
      else {
        await recordFinalFailure(q, data, msg);
        failures.push({ queue: q, file: label, error: msg.slice(0, 200) });
      }
    }
  }
  throw new Error(`queue never went quiet after ${label}`);
}

async function upload(cid: string, files: string[]) {
  const { storeDocument, docMime } = (await import(DOCS)) as {
    storeDocument(db: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>, p: { firmId: string; clientId: string; userId: string; file: File }): Promise<string>;
    docMime(name: string): string;
  };
  for (const f of files) {
    const name = nameOf(f);
    await storeDocument((fn) => withFirm(firmId, fn, { userId: ownerId }), { firmId, clientId: cid, userId: ownerId, file: new File([readFileSync(f)], name, { type: docMime(name) }) });
    await drain(name);
  }
}

const seedReads = (cid: string) => withFirm(firmId, (tx) => tx.insert(documentReads).values(saved.reads.map((r) => ({ firmId, clientId: cid, sha256: r.sha256, kind: r.kind, model: r.model, costMicroUsd: 0, result: r.result }))).onConflictDoNothing());
const newClient = async (name: string) => (await withFirm(firmId, (tx) => tx.insert(clients).values({ firmId, name, gstin: null }).returning({ id: clients.id }), { userId: ownerId }))[0]!.id;

describe.skipIf(!RUN)('Digital Vetri pack — real files, real pipeline, saved AI reads', () => {
  let result: Awaited<ReturnType<typeof compareDv>>;
  const env = { EXTRACTOR: process.env.EXTRACTOR, ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL };

  beforeAll(async () => {
    process.env.EXTRACTOR = 'anthropic';
    process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:9'; // closed: nothing can be paid for
    exp = JSON.parse(readFileSync(EXPECTED, 'utf8')) as Expected;
    saved = JSON.parse(readFileSync(FIXTURE, 'utf8')) as Saved;
    for (const q of Object.values(QUEUES)) await queue(q as QueueName).obliterate({ force: true }).catch(() => undefined); // the tests' own Redis DB
    const f = await makeFirm({ name: 'DV pack firm', anthropicKeyEnc: encryptSecret('sk-ant-offline-never-used', process.env.ENCRYPTION_KEY!) });
    firmId = f.firmId;
    ownerId = f.ownerId;
    clientId = await newClient('Digital Vetri');
    exceptionClientId = await newClient('DV Exception Test Co');
    await seedReads(clientId);
    await seedReads(exceptionClientId);

    const files = packFiles();
    const inFolder = (p: string, folder?: string) => !!folder && relative(PACK, p).startsWith(`${folder}/`);
    const exceptions = files.filter((p) => inFolder(p, exp.exceptionFolder));
    const dups = files.filter((p) => inFolder(p, exp.duplicateFolder));
    const first = files.filter((p) => /\/0[12]_/.test(p));
    const rest = files.filter((p) => !first.includes(p) && !exceptions.includes(p) && !dups.includes(p));
    await upload(clientId, first);
    await upload(clientId, rest);
    await upload(clientId, dups);
    await upload(exceptionClientId, exceptions);
    result = await compareDv(firmId, clientId, exceptionClientId, exp);

    const pass = result.rows.filter((r) => r.ok === true).length;
    const out = join(process.env.LL_DV_REPORT_DIR ?? here, '__fixtures__/dv-pack-last-run.md');
    writeFileSync(out, [
      `# DV pack regression — ${new Date().toISOString()}`, '', `${pass}/${result.rows.filter((r) => r.ok != null).length} figures · documents ${result.docOk}/${exp.documents.length}`, '',
      '| | Area | Item | Expected | Capnero |', '|---|---|---|---|---|', ...result.rows.map((r) => `| ${r.ok == null ? '·' : r.ok ? '✅' : '❌'} | ${r.area} | ${r.item} | ${r.expected} | ${r.actual} |`), '',
      '## Documents', '', '| | File | Expected | Capnero | Note |', '|---|---|---|---|---|', ...result.docRows, '',
      '## Jobs that failed for good', '', ...failures.map((x) => `- ${x.file} (${x.queue}): ${x.error}`), '',
    ].join('\n'));
  }, 60 * 60_000);

  afterAll(async () => {
    process.env.EXTRACTOR = env.EXTRACTOR;
    process.env.ANTHROPIC_BASE_URL = env.ANTHROPIC_BASE_URL;
    await closeAppDb();
  });

  it('no job fails for any reason but a missing saved AI read (no crash, no database error)', () => {
    const real = failures.filter((x) => !/connection error|ECONNREFUSED|fetch failed/i.test(x.error));
    expect(real).toEqual([]);
  });

  it('the Books balance: total debit = total credit', () => {
    const tb = result.rows.find((r) => r.item === 'Dr = Cr');
    expect(tb?.actual).toBe('balanced');
  });

  it('every Ledger entry is posted at most once (no duplicate vouchers)', async () => {
    const twice = await withFirm(firmId, (tx) => tx.execute(sql`
      select p.transaction_id from ${deCapturePostings} p join ${deVouchers} v on v.id = p.voucher_id
      where p.firm_id = ${firmId} and v.status <> 'cancelled' and v.deleted_at is null group by p.transaction_id having count(*) > 1`));
    expect(twice).toHaveLength(0);
  });

  it('a duplicate file adds no accounting: no Ledger entry of a duplicate-folder file reaches the Books', async () => {
    const dup = result.docs.filter((d) => d.path.startsWith(`${exp.duplicateFolder}/`));
    expect(dup.length).toBeGreaterThan(0);
    const live = await withFirm(firmId, (tx) => tx.execute(sql`
      select d.file_name from ${transactions} t join ${clientDocuments} d on d.id = t.document_id
      where d.client_id = ${clientId} and d.file_name like ${`${exp.duplicateFolder} - %`} and t.review_state not in ('duplicate', 'rejected')`));
    expect(live).toHaveLength(0);
  });

  it('a bill whose cash-book row came first is paid once: the cash book row settles the party, the head is not doubled', async () => {
    const rows = await withFirm(firmId, (tx) => tx.select({ category: transactions.category, partyName: transactions.partyName, billKind: transactions.billKind })
      .from(transactions).where(sql`${transactions.clientId} = ${clientId} and ${transactions.amountPaise} = 210000 and ${transactions.reviewState} = 'auto_approved'`));
    const bill = rows.find((r) => r.billKind === 'expense');
    const cash = rows.find((r) => !r.billKind);
    if (bill && cash) {
      expect(cash.category).toBe('supplier');
      expect(cash.partyName?.toUpperCase()).toBe(bill.partyName?.toUpperCase());
    }
  });

  it('nothing changes when the pipeline runs again (re-evaluation is idempotent)', async () => {
    const count = async () => (await withFirm(firmId, (tx) => tx.select({ n: sql<number>`count(*)::int` }).from(deVouchers).where(sql`${deVouchers.firmId} = ${firmId} and ${deVouchers.status} <> 'cancelled' and ${deVouchers.deletedAt} is null`)))[0]!.n;
    const entries = async () => (await withFirm(firmId, (tx) => tx.select({ n: sql<number>`count(*)::int` }).from(transactions).where(inArray(transactions.clientId, [clientId, exceptionClientId]))))[0]!.n;
    const before = [await count(), await entries()];
    for (const cid of [clientId, exceptionClientId]) {
      await recheckPending(firmId, cid, enterDocument);
      await booksSync(firmId, cid);
    }
    await drain('re-run');
    expect([await count(), await entries()]).toEqual(before);
  });

  it('documents: at least as many outcomes as expected as the last accepted run (ratchet)', () => {
    console.log(`documents ${result.docOk}/${exp.documents.length} · figures ${result.rows.filter((r) => r.ok === true).length}/${result.rows.filter((r) => r.ok != null).length} · failed jobs ${failures.length}`);
    expect(result.docOk).toBeGreaterThanOrEqual(Number(process.env.LL_DV_MIN_DOCS ?? 0));
  });

  it('no client document is left in progress without saying why', async () => {
    const busy = await withFirm(firmId, (tx) => tx.select({ n: clientDocuments.fileName, s: clientDocuments.status }).from(clientDocuments)
      .where(sql`${clientDocuments.clientId} in (${clientId}, ${exceptionClientId}) and ${clientDocuments.status} in ('uploaded', 'reading') and coalesce(${clientDocuments.reason}, '') not like 'Processing failed after several tries%'`));
    expect(busy).toEqual([]);
  });
});
