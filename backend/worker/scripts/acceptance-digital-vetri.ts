/**
 * Digital Vetri acceptance run (MASTER_PROMPT §11.4): uploads every file of the test pack as Client Documents of a
 * fresh client, lets the REAL pipeline (worker: sort → read → Ledger → Books) work them, waits until it is quiet, then
 * compares the outcome with the independently prepared expected results
 * (test-data/Digital-Vetri-Expected/expected.json — worked out by hand from the documents, not by LedgerLens).
 *
 *   pnpm --filter @ledgerlens/worker acceptance:dv                       # resume the latest acceptance client (--new: a fresh one)
 *   pnpm --filter @ledgerlens/worker acceptance:dv -- --client <uuid>    # compare an earlier run again (no upload)
 *   pnpm --filter @ledgerlens/worker acceptance:dv -- --workbook         # only write Digital-Vetri-Expected-Results.xlsx
 *   pnpm --filter @ledgerlens/worker acceptance:dv -- --resume <uuid>    # continue a stopped run: upload only missing files
 *   pnpm --filter @ledgerlens/worker acceptance:dv -- --replay-from <uuid> [--replay-exception-from <uuid>]
 *        # FREE replay of the real pack: fresh clients get a copy of an earlier run's saved AI reads, so the whole
 *        # pipeline runs on real documents without paying again. Run the worker with ANTHROPIC_BASE_URL pointing at a
 *        # closed local port (e.g. http://127.0.0.1:9) so a read that was never saved fails instead of being paid for.
 *        # A test aid only: the product never shares reads between clients.
 *   options: --firm <uuid> (default: the firm with a verified AI key), --timeout-min <n> (default 60),
 *            --exception-client <uuid> (with --client: the exception client of that run)
 *
 * As the pack's guide says: the exception folder goes to a second client ("DV Exception Test Co"), and the duplicate
 * folder is uploaded only after everything else has finished. An outcome "a|b" in expected.json accepts either.
 *
 * Needs the worker running (pnpm dev) and an AI key on the firm; without one, documents wait as "awaiting key" and the
 * report says so. Writes a pass/fail table to the console and acceptance-<time>.md beside expected.json.
 */
import { readFileSync, readdirSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { appDb, clientDocuments, clients, documentReads, eq, sql, withFirm } from '@ledgerlens/db';
import { queue, QUEUES } from '@ledgerlens/server';
import type { Tx } from '@ledgerlens/db';
import { compareDv, type Expected, type Row } from './dv-compare';

// Loaded at run time (as the worker does), so the Books module stays out of the worker's own type graph.
const M = { docs: '@ledgerlens/modules/clients/server/documents' };
const { storeDocument, docMime } = (await import(M.docs)) as {
  storeDocument(db: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>, p: { firmId: string; clientId: string; userId: string; file: File }): Promise<string>;
  docMime(name: string): string;
};
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '../../..');
const PACK = join(root, 'test-data/Digital-Vetri-Complete-Test-Pack');
const EXPECTED_DIR = join(root, 'test-data/Digital-Vetri-Expected');

const arg = (k: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : undefined; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const rows: Row[] = [];

function packFiles(): string[] {
  const out: string[] = [];
  const walk = (d: string) => { for (const n of readdirSync(d).sort()) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else out.push(p); } };
  for (const d of readdirSync(PACK).sort()) if (/^\d\d_/.test(d)) walk(join(PACK, d));
  return out;
}

async function quiet(firmId: string, clientId: string, timeoutMin: number) {
  const until = Date.now() + timeoutMin * 60_000;
  let calm = 0;
  while (Date.now() < until) {
    const [busy] = await withFirm(firmId, (tx) => tx.select({ n: sql<number>`count(*)::int` }).from(clientDocuments)
      .where(sql`${clientDocuments.clientId} = ${clientId} and ${clientDocuments.status} in ('uploaded','reading')`));
    let jobs = 0;
    // Scheduled (repeatable) jobs sit in 'delayed' for ever: only one-off delayed jobs (retries, back-offs) count as work.
    for (const name of Object.values(QUEUES)) {
      const q = queue(name);
      const c = await q.getJobCounts('waiting', 'active');
      const delayed = (await q.getJobs(['delayed'])).filter((j) => !j.repeatJobKey).length;
      jobs += (c.waiting ?? 0) + (c.active ?? 0) + delayed;
    }
    calm = busy!.n === 0 && jobs === 0 ? calm + 1 : 0;
    process.stdout.write(`\r  working: ${busy!.n} documents, ${jobs} queued jobs   `);
    if (calm >= 2) { process.stdout.write('\n'); return true; }
    await sleep(5_000);
  }
  process.stdout.write('\n');
  return false;
}

/** The expected results as a workbook (for people): documents, closing balances, ledgers, notes. */
async function writeWorkbook(exp: Expected) {
  const { default: ExcelJS } = await import('exceljs');
  const wb = new ExcelJS.Workbook();
  const rupees = (p: number) => Math.round(p) / 100;
  const sheet = (name: string, head: string[], rows: (string | number)[][]) => {
    const ws = wb.addWorksheet(name);
    ws.addRow(head).font = { bold: true };
    for (const r of rows) ws.addRow(r);
    ws.columns.forEach((c) => { c.width = 24; });
  };
  sheet('Summary', ['Item', 'Expected'], [
    ['Period', `${exp.period.from} to ${exp.period.to} (openings as on ${exp.period.openingAsOf})`],
    ['Net profit', rupees(exp.pnl.netProfitPaise ?? 0)], ['Trial balance Dr', rupees(exp.trialBalance.totalDrPaise)], ['Trial balance Cr', rupees(exp.trialBalance.totalCrPaise)],
    ...exp.closing.bank.map((b) => [`Bank: ${b.name}`, rupees(b.closingPaise)]), ['Cash in hand', rupees(exp.closing.cashPaise ?? 0)],
    ...exp.closing.loans.map((l) => [`Loan: ${l.lender}`, rupees(l.closingPaise)]), ['TDS payable', rupees(exp.closing.tdsPayablePaise ?? 0)],
  ]);
  sheet('Documents', ['File', 'Expected outcome', 'Why'], exp.documents.map((d) => [d.path, d.outcome, d.why]));
  sheet('Receivables', ['Customer', 'Pending (advance negative)'], exp.closing.receivables.map((r) => [r.party, rupees(r.pendingPaise)]));
  sheet('Payables', ['Supplier', 'Pending (advance negative)'], exp.closing.payables.map((r) => [r.party, rupees(r.pendingPaise)]));
  sheet('GST', ['Ledger', 'Closing'], Object.entries(exp.closing.gst ?? {}).map(([k, v]) => [k, rupees(Number(v))]));
  sheet('Ledgers', ['Ledger (calc.py name)', 'Closing (Dr + / Cr -)'], Object.entries(exp.ledgerDetail ?? {}).map(([k, v]) => [k, v]));
  sheet('Not verifiable', ['Note'], exp.notVerifiable.map((n) => [n]));
  const out = join(EXPECTED_DIR, 'Digital-Vetri-Expected-Results.xlsx');
  await wb.xlsx.writeFile(out);
  console.log(`Workbook: ${out}`);
}

async function main() {
  if (!existsSync(join(EXPECTED_DIR, 'expected.json'))) throw new Error(`No ${join(EXPECTED_DIR, 'expected.json')}: prepare the expected results first`);
  const exp = JSON.parse(readFileSync(join(EXPECTED_DIR, 'expected.json'), 'utf8')) as Expected;
  if (process.argv.includes('--workbook')) { await writeWorkbook(exp); process.exit(0); }
  const db = appDb();
  // firms and memberships are behind row-level security: list firm ids through the security-definer helper, then read
  // each firm inside its own context.
  const ids = ((await db.execute(sql`select * from ll_list_firm_ids()`)) as unknown as Record<string, string>[]).map((r) => Object.values(r)[0]!);
  let firmId = arg('firm');
  if (!firmId) {
    let best: { id: string; at: Date } | undefined;
    for (const id of ids) {
      const [f] = (await withFirm(id, (tx) => tx.execute(sql`select anthropic_key_verified_at as at from firms where id = ${id}`))) as unknown as { at: Date | null }[];
      if (f?.at && (!best || f.at > best.at)) best = { id, at: f.at };
    }
    firmId = best?.id;
  }
  if (!firmId) throw new Error(`No firm with a verified AI key (${ids.length} firms checked): add one in Settings → API keys, or pass --firm`);
  const owner = ((await withFirm(firmId, (tx) => tx.execute(sql`select user_id from memberships where firm_id = ${firmId} order by created_at limit 1`))) as unknown as { user_id: string }[])[0]?.user_id;
  if (!owner) throw new Error('The firm has no member to upload as');

  const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
  const newClient = async (name: string) => {
    const id = randomUUID();
    await withFirm(firmId, (tx) => tx.insert(clients).values({ id, firmId, name, gstin: null }), { userId: owner });
    console.log(`Client "${name}" (${id})`);
    return id;
  };
  // Replay: copy an earlier run's saved AI reads to the fresh client (dates kept, so the report counts them as reused).
  const copyReads = async (from: string | undefined, to: string) => {
    if (!from) return;
    const n = await withFirm(firmId, async (tx) => {
      const src = await tx.select().from(documentReads).where(eq(documentReads.clientId, from));
      if (src.length) await tx.insert(documentReads).values(src.map(({ id: _id, ...r }) => ({ ...r, clientId: to })));
      return src.length;
    });
    console.log(`  replay: ${n} saved AI reads copied from ${from}`);
  };
  // A resumed run uploads only files the client does not have yet, so no document is read (and paid for) twice.
  const have = async (cid: string) => new Set((await withFirm(firmId, (tx) => tx.select({ n: clientDocuments.fileName }).from(clientDocuments).where(eq(clientDocuments.clientId, cid)))).map((r) => r.n));
  const upload = async (cid: string, label: string, batch: string[]) => {
    const got = await have(cid);
    const todo = batch.filter((f) => !got.has(relative(PACK, f).replace(/\//g, ' - ')));
    console.log(`Uploading ${label}: ${todo.length} files${todo.length < batch.length ? ` (${batch.length - todo.length} already there)` : ''}`);
    for (const f of todo) {
      const name = relative(PACK, f).replace(/\//g, ' - ');
      const file = new File([readFileSync(f)], name, { type: docMime(name) });
      await storeDocument((fn) => withFirm(firmId, fn, { userId: owner }), { firmId, clientId: cid, userId: owner, file });
    }
    if (!(await quiet(firmId, cid, Number(arg('timeout-min') ?? 60)))) console.log('  ! still busy at the time limit — comparing what is done');
  };
  const inFolder = (f: string, folder?: string) => !!folder && relative(PACK, f).startsWith(`${folder}/`);

  let clientId = arg('client');
  let exceptionClientId = arg('exception-client');
  const runStart = new Date();
  // No new acceptance client each time: the latest one is resumed (only missing files are uploaded, saved AI reads are
  // reused), unless --new asks for a fresh one.
  let resume = arg('resume');
  const replayFrom = arg('replay-from');
  if (replayFrom && !/^http:\/\/(127\.0\.0\.1|localhost)/.test(process.env.ANTHROPIC_BASE_URL ?? '')) {
    throw new Error('Replay is free only when AI calls cannot leave this machine: set ANTHROPIC_BASE_URL=http://127.0.0.1:9 here and for the worker');
  }
  if (!resume && !clientId && !process.argv.includes('--new') && !replayFrom) {
    const [last] = await withFirm(firmId, (tx) => tx.select({ id: clients.id }).from(clients)
      .where(sql`${clients.name} like 'Digital Vetri (acceptance %'`).orderBy(sql`${clients.createdAt} desc`).limit(1));
    resume = last?.id;
  }
  if (!clientId) {
    let excName = `DV Exception Test Co (acceptance ${stamp})`;
    if (resume) {
      const [c] = await withFirm(firmId, (tx) => tx.select({ name: clients.name }).from(clients).where(eq(clients.id, resume)));
      if (!c) throw new Error(`No client ${resume} to resume`);
      clientId = resume;
      excName = c.name.replace(/^Digital Vetri/, 'DV Exception Test Co');
      const [e] = await withFirm(firmId, (tx) => tx.select({ id: clients.id }).from(clients).where(eq(clients.name, excName)));
      exceptionClientId = e?.id;
      console.log(`Resuming "${c.name}" (${resume})`);
    } else {
      clientId = await newClient(`Digital Vetri (acceptance ${stamp}${replayFrom ? ' replay' : ''})`);
      await copyReads(replayFrom, clientId);
    }
    const files = packFiles();
    const exceptions = files.filter((f) => inFolder(f, exp.exceptionFolder));
    const dups = files.filter((f) => inFolder(f, exp.duplicateFolder));
    const first = files.filter((f) => /\/0[12]_/.test(f)); // masters and opening balances first, as a firm would
    const rest = files.filter((f) => !first.includes(f) && !exceptions.includes(f) && !dups.includes(f));
    await upload(clientId, 'masters + openings', first);
    await upload(clientId, 'all other documents', rest);
    if (dups.length) await upload(clientId, 'duplicate tests (after the rest)', dups);
    if (exceptions.length) {
      if (!exceptionClientId) {
        exceptionClientId = await newClient(excName);
        await copyReads(arg('replay-exception-from'), exceptionClientId);
      }
      await upload(exceptionClientId, 'exception tests', exceptions);
    }
  }

  // ---- documents and Books, judged against expected.json
  const { rows: judged, docRows, docOk } = await compareDv(firmId, clientId, exceptionClientId, exp);
  rows.push(...judged);
  const clientIds = [clientId, exceptionClientId].filter((x): x is string => !!x);
  const docs = (await Promise.all(clientIds.map((cid) => withFirm(firmId, (tx) => tx.select().from(clientDocuments).where(eq(clientDocuments.clientId, cid)))))).flat();

  // ---- AI reads: which files were read (paid) in this run, which reused a saved read, which were never read by the AI
  const reads = (await Promise.all(clientIds.map((cid) => withFirm(firmId, (tx) => tx.select({ sha256: documentReads.sha256, createdAt: documentReads.createdAt }).from(documentReads).where(eq(documentReads.clientId, cid)))))).flat();
  const readTally = { extracted: 0, reused: 0, notRead: 0 };
  for (const d of docs) {
    const mine = reads.filter((x) => x.sha256 === d.sha256);
    if (!mine.length) readTally.notRead++;
    else if (mine.some((x) => x.createdAt >= runStart)) readTally.extracted++;
    else readTally.reused++;
  }
  const readLine = `AI reads: ${readTally.extracted} files read in this run · ${readTally.reused} reused a saved read · ${readTally.notRead} without an AI read (spreadsheets, or read before saved reads)`;
  console.log(readLine);

  // ---- report
  const pass = rows.filter((r) => r.ok === true).length, fail = rows.filter((r) => r.ok === false).length;
  console.table(rows.map((r) => ({ '': r.ok == null ? '·' : r.ok ? 'PASS' : 'FAIL', area: r.area, item: r.item, expected: r.expected, actual: r.actual })));
  console.log(`\n${pass} passed, ${fail} failed · documents ${docOk}/${exp.documents.length}`);
  const md = [
    `# Digital Vetri acceptance run — ${new Date().toISOString()}`, '', `Firm ${firmId} · client ${clientId}${exceptionClientId ? ` · exception client ${exceptionClientId}` : ''}`, '',
    `**${pass} passed, ${fail} failed** · documents as expected ${docOk}/${exp.documents.length}`, '', readLine, '',
    '| | Area | Item | Expected | LedgerLens |', '|---|---|---|---|---|',
    ...rows.map((r) => `| ${r.ok == null ? '·' : r.ok ? '✅' : '❌'} | ${r.area} | ${r.item} | ${r.expected} | ${r.actual} |`), '',
    '## Documents', '', '| | File | Expected | LedgerLens | Note |', '|---|---|---|---|---|', ...docRows, '',
    '## Not verifiable from the documents', '', ...exp.notVerifiable.map((n) => `- ${n}`), '',
  ].join('\n');
  const out = join(EXPECTED_DIR, `acceptance-${new Date().toISOString().replace(/[:.]/g, '-')}.md`);
  writeFileSync(out, md);
  console.log(`Report: ${out}`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(2); });
