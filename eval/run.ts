/**
 * Extraction accuracy harness (Gate 3.2, Appendix C). Scores eval/golden/*.json (+ image) through the SAME pipeline
 * the worker uses: primary model → validate → fallback model → validate → decision.
 *
 *   EXTRACTOR=anthropic ANTHROPIC_API_KEY=… pnpm eval            # real run (Gate 3 evidence)
 *   EVAL_DIR=eval/synthetic EXTRACTOR=mock pnpm eval            # harness self-test only — NOT gate evidence
 *
 * Gate thresholds: amount ≥ 99%, UTR ≥ 97%, txn_status ≥ 99%, wrong auto-approvals = 0. Exit code 1 on regression
 * (CI fails). Set EVAL_MIN_IMAGES=200 for the gate run.
 */
import { readdirSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import sharp from 'sharp';
import { createExtractor, decideReview, normalizeExtraction, validate, type Extractor } from '@ledgerlens/core';

interface Golden {
  image: string;
  expected: { is_payment_screenshot: boolean; amount_paise?: number; utr?: string | null; txn_status?: string; provider?: string; payee_vpa?: string };
  tags?: string[];
  message_ts?: string;
}

const dir = resolve(process.env.EVAL_DIR ?? "golden");
const mode = (process.env.EXTRACTOR ?? 'mock') as 'anthropic' | 'mock';
const mk = (model: string): Extractor => createExtractor({ EXTRACTOR: mode, ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY, model });
const primary = mk(process.env.ANTHROPIC_MODEL_PRIMARY ?? 'claude-haiku-5-5');
const fallback = mk(process.env.ANTHROPIC_MODEL_FALLBACK ?? 'claude-sonnet-5-5');
const THRESHOLD = Number(process.env.EVAL_THRESHOLD ?? 0.9);

const files = readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
if (!files.length) {
  console.error(`No golden files in ${dir}. Add ≥200 anonymized screenshots + JSON (Appendix C) before the Gate 3 run.`);
  process.exit(2);
}
const min = Number(process.env.EVAL_MIN_IMAGES ?? 0);

const stat = { n: 0, payments: 0, amountOk: 0, utrOk: 0, utrN: 0, statusOk: 0, isPayOk: 0, auto: 0, review: 0, wrongAuto: [] as string[], fallback: 0, cost: 0, byTag: {} as Record<string, { n: number; ok: number }> };
const rows: string[] = [];

for (const f of files) {
  const g = JSON.parse(readFileSync(join(dir, f), 'utf8')) as Golden;
  const raw = readFileSync(join(dir, g.image));
  // Same normalization as ingest-media (mock extractor reads the original's payload chunk).
  const image = mode === 'mock' ? raw : await sharp(raw).rotate().resize({ width: 2000, height: 2000, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
  const messageTs = g.message_ts ? new Date(g.message_ts) : new Date();
  stat.n++;
  const run = async (ex: Extractor) => {
    const r = await ex.extract({ image, mime: mode === 'mock' ? 'image/png' : 'image/jpeg' });
    stat.cost += r.costMicroUsd;
    if (!r.raw.is_payment_screenshot) return { r, n: null, pass: false };
    const n = normalizeExtraction(r.raw, { messageTs, tz: 'Asia/Kolkata' });
    const v = validate(n, { messageTs, maxAmountPaise: 10_00_000_00, issues: r.raw.issues ?? [] });
    return { r, n, pass: decideReview({ critical: v.critical, overallConfidence: n.overallConfidence, threshold: THRESHOLD }) === 'auto_approved' };
  };
  let a = await run(primary);
  if (a.n && !a.pass) {
    stat.fallback++;
    const b = await run(fallback);
    if (b.n && (b.pass || !a.n)) a = b;
  }
  const exp = g.expected;
  const isPay = !!a.n;
  if (isPay === exp.is_payment_screenshot) stat.isPayOk++;
  if (!exp.is_payment_screenshot) {
    rows.push(`${f}\tnot_payment\t${isPay ? 'WRONG (read as payment)' : 'ok'}`);
    continue;
  }
  stat.payments++;
  const amountOk = a.n?.amountPaise === exp.amount_paise;
  const utrOk = exp.utr === undefined ? true : (a.n?.utr ?? null) === exp.utr;
  const statusOk = exp.txn_status === undefined ? true : a.n?.txnStatus === exp.txn_status;
  if (exp.utr !== undefined) stat.utrN++;
  stat.amountOk += +amountOk;
  stat.utrOk += +(exp.utr !== undefined && utrOk);
  stat.statusOk += +statusOk;
  if (a.pass) stat.auto++;
  else stat.review++;
  if (a.pass && (!amountOk || !utrOk)) stat.wrongAuto.push(f);
  for (const t of g.tags ?? []) {
    stat.byTag[t] ??= { n: 0, ok: 0 };
    stat.byTag[t].n++;
    stat.byTag[t].ok += +(amountOk && utrOk);
  }
  rows.push(`${f}\t${a.pass ? 'auto' : 'review'}\tamount ${amountOk ? 'ok' : `${a.n?.amountPaise} ≠ ${exp.amount_paise}`}\tutr ${utrOk ? 'ok' : `${a.n?.utr} ≠ ${exp.utr}`}`);
}

const pct = (a: number, b: number) => (b ? ((a / b) * 100).toFixed(2) + '%' : 'n/a');
const report = [
  `LedgerLens extraction eval — ${new Date().toISOString()} — extractor=${mode}${mode === 'mock' ? ' (HARNESS SELF-TEST, NOT GATE EVIDENCE)' : ''}`,
  `dataset: ${dir} — ${stat.n} images (${stat.payments} payments)`,
  '',
  '| metric | value | gate |',
  '|---|---|---|',
  `| amount exact-match | ${pct(stat.amountOk, stat.payments)} | ≥ 99% |`,
  `| UTR exact-match | ${pct(stat.utrOk, stat.utrN)} | ≥ 97% |`,
  `| txn_status | ${pct(stat.statusOk, stat.payments)} | ≥ 99% |`,
  `| payment / not-payment classification | ${pct(stat.isPayOk, stat.n)} | — |`,
  `| auto-approved / needs review | ${stat.auto} / ${stat.review} | — |`,
  `| WRONG amount or UTR auto-approved | ${stat.wrongAuto.length} ${stat.wrongAuto.join(', ')} | = 0 |`,
  `| Sonnet fallback rate | ${pct(stat.fallback, stat.n)} | < 10% expected |`,
  `| avg cost per capture | $${(stat.cost / 1e6 / Math.max(1, stat.n)).toFixed(5)} | — |`,
  '',
  'by tag (amount+UTR correct):',
  ...Object.entries(stat.byTag).map(([t, v]) => `  ${t}: ${v.ok}/${v.n}`),
  '',
  ...rows,
].join('\n');
console.log(report);
mkdirSync('reports', { recursive: true });
writeFileSync(`reports/${new Date().toISOString().replace(/[:.]/g, '-')}-${mode}.md`, report);

const fail =
  stat.n < min || stat.wrongAuto.length > 0 || stat.amountOk / stat.payments < 0.99 || (stat.utrN && stat.utrOk / stat.utrN < 0.97) || stat.statusOk / stat.payments < 0.99;
process.exit(fail ? 1 : 0);
