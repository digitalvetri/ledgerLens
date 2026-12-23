/**
 * Extraction accuracy harness (Gate 3.2, Appendix C). Scores backend/eval/golden/*.json (+ image) through the SAME pipeline
 * the worker uses: primary model → validate → fallback model → validate → decision.
 *
 *   EXTRACTOR=anthropic ANTHROPIC_API_KEY=… pnpm eval            # real run (Gate 3 evidence)
 *   EVAL_DIR=backend/eval/synthetic EXTRACTOR=mock pnpm eval            # harness self-test only — NOT gate evidence
 *
 * Gate thresholds: amount ≥ 99%, UTR ≥ 97%, txn_status ≥ 99%, wrong auto-approvals = 0. Exit code 1 on regression
 * (CI fails). Set EVAL_MIN_IMAGES=200 for the gate run.
 */
import { readdirSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import sharp from 'sharp';
import { createExtractor, decideReview, normalizeExtraction, validate, validateBill, type Extractor, type Normalized } from '@ledgerlens/core';
import { billOverallConfidence, normalizeBill, type NormalizedBill } from '@ledgerlens/core/extraction/bill';

interface Golden {
  /** file name — .png/.jpg image or .pdf (bills / invoices) */
  image: string;
  expected: {
    is_payment_screenshot: boolean;
    /** §5.5; when absent: payment_screenshot if is_payment_screenshot else other */
    document_type?: 'payment_screenshot' | 'bill' | 'bank_statement' | 'other';
    /** payments: amount; bills: total (null = no single total expected, e.g. multi-total) */
    amount_paise?: number | null;
    utr?: string | null; txn_status?: string; provider?: string; payee_vpa?: string;
    // bills
    bill_no?: string; pay_mode?: string; direction?: 'inflow' | 'outflow'; needs_review?: boolean; flags?: string[];
  };
  tags?: string[];
  message_ts?: string;
  /** the client's own name (bills: own sales invoice → inflow) */
  client_name?: string;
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

const stat = { n: 0, payments: 0, amountOk: 0, utrOk: 0, utrN: 0, statusOk: 0, isPayOk: 0, docTypeOk: 0, auto: 0, review: 0, wrongAuto: [] as string[], fallback: 0, cost: 0, byTag: {} as Record<string, { n: number; ok: number }> };
const billStat = { n: 0, totalOk: 0, fieldsOk: 0, fieldsN: 0, reviewOk: 0, reviewN: 0, auto: 0, review: 0, wrongAuto: [] as string[] };
const docTypes = new Map<string, { n: number; ok: number }>();
const rows: string[] = [];

for (const f of files) {
  const g = JSON.parse(readFileSync(join(dir, f), 'utf8')) as Golden;
  const raw = readFileSync(join(dir, g.image));
  const isPdf = g.image.toLowerCase().endsWith('.pdf');
  // Same normalization as ingest-media (mock extractor reads the original's payload chunk). PDFs are sent as-is.
  const file = mode === 'mock' || isPdf ? raw : await sharp(raw).rotate().resize({ width: 2000, height: 2000, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
  const mime = isPdf ? 'application/pdf' : mode === 'mock' ? 'image/png' : 'image/jpeg';
  const messageTs = g.message_ts ? new Date(g.message_ts) : new Date();
  stat.n++;
  type Run = { r: Awaited<ReturnType<Extractor['extract']>>; n: Normalized | null; b: NormalizedBill | null; flags: string[]; pass: boolean };
  const run = async (ex: Extractor): Promise<Run> => {
    const r = await ex.extract({ file, mime });
    stat.cost += r.costMicroUsd;
    if (r.raw.document_type === 'bill') {
      const b = normalizeBill(r.raw.bill, { messageTs, tz: 'Asia/Kolkata', clientName: g.client_name ?? null });
      const overall = billOverallConfidence(b, r.raw.field_confidence);
      const v = validateBill(b, r.raw.field_confidence, overall, { now: messageTs, maxAmountPaise: 10_00_000_00, issues: r.raw.issues });
      return { r, n: null, b, flags: v.flags, pass: decideReview({ critical: v.critical, overallConfidence: overall, threshold: THRESHOLD }) === 'auto_approved' };
    }
    if (!r.raw.is_payment_screenshot) return { r, n: null, b: null, flags: [], pass: false };
    const n = normalizeExtraction(r.raw, { messageTs, tz: 'Asia/Kolkata' });
    const v = validate(n, { messageTs, maxAmountPaise: 10_00_000_00, issues: r.raw.issues ?? [] });
    return { r, n, b: null, flags: v.flags, pass: decideReview({ critical: v.critical, overallConfidence: n.overallConfidence, threshold: THRESHOLD }) === 'auto_approved' };
  };
  let a = await run(primary);
  if ((a.n || a.b) && !a.pass) {
    stat.fallback++;
    const b = await run(fallback);
    if ((b.n || b.b) && b.pass) a = b;
  }
  const exp = g.expected;
  const expType = exp.document_type ?? (exp.is_payment_screenshot ? 'payment_screenshot' : 'other');
  const gotType = a.r.raw.document_type;
  const dt = docTypes.get(expType) ?? { n: 0, ok: 0 };
  dt.n++;
  dt.ok += +(gotType === expType);
  docTypes.set(expType, dt);
  stat.docTypeOk += +(gotType === expType);
  const isPay = !!a.n;
  if (isPay === exp.is_payment_screenshot) stat.isPayOk++;

  if (expType === 'bill') {
    billStat.n++;
    const bn = a.b;
    const totalOk = exp.amount_paise === undefined ? true : (bn?.amountPaise ?? null) === exp.amount_paise;
    billStat.totalOk += +totalOk;
    const checks: [string, unknown, unknown][] = [];
    if (exp.bill_no !== undefined) checks.push(['bill_no', bn?.billNo, exp.bill_no]);
    if (exp.pay_mode !== undefined) checks.push(['pay_mode', bn?.payMode, exp.pay_mode]);
    if (exp.direction !== undefined) checks.push(['direction', bn?.direction, exp.direction]);
    for (const fl of exp.flags ?? []) checks.push([`flag ${fl}`, a.flags.includes(fl), true]);
    const bad = checks.filter(([, got, want]) => got !== want);
    billStat.fieldsN += checks.length;
    billStat.fieldsOk += checks.length - bad.length;
    if (exp.needs_review !== undefined) {
      billStat.reviewN++;
      billStat.reviewOk += +(exp.needs_review === !a.pass);
    }
    if (a.pass) billStat.auto++;
    else billStat.review++;
    if (a.pass && (!totalOk || exp.needs_review)) billStat.wrongAuto.push(f);
    for (const t of g.tags ?? []) {
      stat.byTag[t] ??= { n: 0, ok: 0 };
      stat.byTag[t].n++;
      stat.byTag[t].ok += +(totalOk && !bad.length && gotType === 'bill');
    }
    rows.push(`${f}\tbill:${gotType}\t${a.pass ? 'auto' : 'review'}\ttotal ${totalOk ? 'ok' : `${bn?.amountPaise} ≠ ${exp.amount_paise}`}${bad.map(([k, got, want]) => `\t${k} ${String(got)} ≠ ${String(want)}`).join('')}`);
    continue;
  }
  if (!exp.is_payment_screenshot) {
    rows.push(`${f}\t${expType}\t${isPay || a.b ? `WRONG (read as ${gotType})` : gotType === expType ? 'ok' : `type ${gotType} ≠ ${expType}`}`);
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
  `Capnero extraction eval — ${new Date().toISOString()} — extractor=${mode}${mode === 'mock' ? ' (HARNESS SELF-TEST, NOT GATE EVIDENCE)' : ''}`,
  `dataset: ${dir} — ${stat.n} files (${stat.payments} payments, ${billStat.n} bills)`,
  '',
  '| metric | value | gate |',
  '|---|---|---|',
  `| amount exact-match | ${pct(stat.amountOk, stat.payments)} | ≥ 99% |`,
  `| UTR exact-match | ${pct(stat.utrOk, stat.utrN)} | ≥ 97% |`,
  `| txn_status | ${pct(stat.statusOk, stat.payments)} | ≥ 99% |`,
  `| payment / not-payment classification | ${pct(stat.isPayOk, stat.n)} | — |`,
  `| document_type accuracy | ${pct(stat.docTypeOk, stat.n)} | — |`,
  `| auto-approved / needs review | ${stat.auto} / ${stat.review} | — |`,
  `| WRONG amount or UTR auto-approved | ${stat.wrongAuto.length} ${stat.wrongAuto.join(', ')} | = 0 |`,
  `| Sonnet fallback rate | ${pct(stat.fallback, stat.n)} | < 10% expected |`,
  `| avg cost per capture | $${(stat.cost / 1e6 / Math.max(1, stat.n)).toFixed(5)} | — |`,
  '',
  'bills (§5.5):',
  '',
  '| metric | value | gate |',
  '|---|---|---|',
  `| bill total exact-match | ${pct(billStat.totalOk, billStat.n)} | — |`,
  `| bill fields (bill_no, pay_mode, direction, expected flags) | ${pct(billStat.fieldsOk, billStat.fieldsN)} | — |`,
  `| expected review decision (multi-total etc.) | ${pct(billStat.reviewOk, billStat.reviewN)} | — |`,
  `| auto-approved / needs review | ${billStat.auto} / ${billStat.review} | — |`,
  `| WRONG bill total auto-approved | ${billStat.wrongAuto.length} ${billStat.wrongAuto.join(', ')} | = 0 |`,
  '',
  'document_type by expected class (correct/total):',
  ...[...docTypes.entries()].map(([t, v]) => `  ${t}: ${v.ok}/${v.n}`),
  '',
  'by tag (payments: amount+UTR correct; bills: total+fields correct):',
  ...Object.entries(stat.byTag).map(([t, v]) => `  ${t}: ${v.ok}/${v.n}`),
  '',
  ...rows,
].join('\n');
console.log(report);
mkdirSync('reports', { recursive: true });
writeFileSync(`reports/${new Date().toISOString().replace(/[:.]/g, '-')}-${mode}.md`, report);

const fail =
  stat.n < min || stat.wrongAuto.length > 0 || billStat.wrongAuto.length > 0 || stat.amountOk / stat.payments < 0.99 || (stat.utrN && stat.utrOk / stat.utrN < 0.97) || stat.statusOk / stat.payments < 0.99;
process.exit(fail ? 1 : 0);
