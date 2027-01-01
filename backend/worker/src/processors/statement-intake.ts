/**
 * statement-intake (§6.1): one statement file (WhatsApp or upload) → bank_lines on the right bank account.
 *   detect file kind → parse (CSV/XLSX mapping · text PDF templates · AI for scans/photos) → find the account
 *   → running-balance check → insert lines (line_hash dedupe) → auto-ignore bank charges → debounced re-tally.
 * Each stop needing a human sets a parse_status with one clear action: needs_mapping / needs_account /
 * needs_password / awaiting_key / failed.
 */
import {
  applyMapping,
  autoReadStatement,
  checkRunningBalance,
  chronological,
  decryptSecret,
  detectDateFormat,
  findHeaderRow,
  headerFingerprint,
  ignoreReasonFor,
  printedOpeningPaise,
  ownTransferReason,
  readStatement,
  withLineHashes,
  type StatementLine,
} from '@ledgerlens/core';
import { createHash } from 'node:crypto';
import { passwordCandidates } from '@ledgerlens/core/file-password';
import { createStatementExtractor, normalizeStatementExtraction, type StatementExtractor } from '@ledgerlens/core/statement-extractor';
import { and, bankAccounts, bankLines, bankMappings, bankStatements, captures, clientDocuments, eq, firms, sql, withFirm, type DocumentResult } from '@ledgerlens/db';
import { audit, bumpUsage, ensureBankAccount, enqueue, firmKeys, getObject, logger, publish, putObject, sameBank } from '@ledgerlens/server';
import { clientFilePasswords, hideInCapture, rememberFilePassword, unlockedPdf } from '@ledgerlens/server/file-passwords';
import { readOnce } from './read-once';

type FileKind = 'csv' | 'xlsx' | 'pdf_text' | 'pdf_scanned' | 'image';
type Parsed = { bank: string | null; last4: string | null; lines: StatementLine[]; opening: number | null; closing: number | null; model?: string | null; checkBalance: boolean };

export interface IntakeDeps {
  statementExtractor?: StatementExtractor;
  load?: (key: string) => Promise<Buffer>;
}

export type IntakeOutcome = { status: string; inserted?: number; duplicates?: number; error?: string };

const BANK_PATTERNS: [RegExp, string][] = [
  [/\b(state bank of india|sbi|sbin)\b/i, 'SBI'],
  [/\b(hdfc)\b/i, 'HDFC Bank'],
  [/\b(icici|icic)\b/i, 'ICICI Bank'],
  [/\b(axis|utib)\b/i, 'Axis Bank'],
  [/\b(kotak|kkbk)\b/i, 'Kotak Bank'],
  [/\b(canara|cnrb)\b/i, 'Canara Bank'],
  [/\b(indian bank|idib)\b/i, 'Indian Bank'],
];
export const detectBankFromText = (t: string) => BANK_PATTERNS.find(([re]) => re.test(t))?.[1] ?? null;
const norm = (b: string | null | undefined) => (b ?? '').toLowerCase().replace(/\b(bank|ltd|limited|of india)\b/g, '').replace(/[^a-z]/g, '');

export function fileKindOf(name: string | null, buf: Buffer): FileKind {
  const n = (name ?? '').toLowerCase();
  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf_text';
  if (buf[0] === 0x50 && buf[1] === 0x4b) return 'xlsx';
  if (buf[0] === 0x89 && buf[1] === 0x50) return 'image';
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'image';
  if (n.endsWith('.xlsx')) return 'xlsx';
  if (/\.(png|jpe?g|webp)$/.test(n)) return 'image';
  return 'csv';
}

const MIME: Record<FileKind, string> = { csv: 'text/csv', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', pdf_text: 'application/pdf', pdf_scanned: 'application/pdf', image: 'image/png' };

export async function statementIntake(firmId: string, statementId: string, deps: IntakeDeps = {}): Promise<IntakeOutcome> {
  const load = deps.load ?? getObject;
  const ctx = await withFirm(firmId, async (tx) => {
    const [s] = await tx
      .update(bankStatements)
      .set({ parseStatus: 'extracting', parseError: null })
      .where(and(eq(bankStatements.id, statementId), sql`${bankStatements.parseStatus} in ('queued', 'failed', 'needs_account', 'needs_mapping', 'needs_password', 'awaiting_key') or (${bankStatements.id} = ${statementId} and ${bankStatements.parseStatus} = 'extracting' and ${bankStatements.updatedAt} < now() - interval '10 minutes')`))
      .returning();
    if (!s) return null;
    const accounts = await tx.select().from(bankAccounts).where(and(eq(bankAccounts.firmId, firmId), eq(bankAccounts.clientId, s.clientId)));
    const [f] = await tx.select({ settings: firms.settings }).from(firms).where(eq(firms.id, firmId));
    // The message the file came with may give the password of a locked PDF.
    const [c] = s.captureId ? await tx.select({ caption: captures.caption }).from(captures).where(eq(captures.id, s.captureId)) : [];
    return { s, accounts, known: await clientFilePasswords(tx, s.clientId), caption: c?.caption ?? null, tz: f?.settings.timezone ?? 'Asia/Kolkata' };
  });
  if (!ctx) return { status: 'skipped' };
  const { s, accounts, known, caption, tz } = ctx;
  // The client document that carried this statement shows what happened to it: read (with its lines) or why not.
  const docResult = (result: DocumentResult) => withFirm(firmId, (tx) => tx.update(clientDocuments).set({ result }).where(eq(clientDocuments.statementId, statementId)));
  const WHY: Record<string, string> = {
    needs_mapping: 'Bank statement: its columns need mapping once (Bank statements page) — nothing was entered yet',
    needs_account: 'Bank statement: pick its bank account (Bank statements page) — nothing was entered yet',
    needs_password: 'Bank statement: the PDF is password-protected — enter its password (Bank statements page)',
    awaiting_key: 'Bank statement: no AI key to read it (Settings → API keys) — nothing was entered yet',
    failed: 'Bank statement could not be read',
  };
  const setStatus = async (parseStatus: 'needs_mapping' | 'needs_account' | 'needs_password' | 'awaiting_key' | 'failed', patch: Partial<typeof bankStatements.$inferInsert> = {}) => {
    await withFirm(firmId, (tx) => tx.update(bankStatements).set({ parseStatus, ...patch }).where(eq(bankStatements.id, statementId)));
    await docResult({ held: true, note: [WHY[parseStatus], patch.parseError].filter(Boolean).join(': ') });
    await publish(firmId, { type: 'statement', statementId, clientId: s.clientId, parseStatus });
    logger.info({ firmId, statementId, parseStatus, error: patch.parseError }, 'statement-intake stopped');
    return { status: parseStatus, error: patch.parseError ?? undefined };
  };

  try {
    let buf = await load(s.fileKey);
    let fileKind: FileKind = (s.fileKind as FileKind | null) ?? fileKindOf(s.fileName, buf);
    let parsed: Parsed | null = null;

    // ------------------------------------------------------------ CSV / XLSX: saved mapping by header fingerprint
    if (fileKind === 'csv' || fileKind === 'xlsx') {
      const { rows } = await readStatement(buf, s.fileName ?? (fileKind === 'xlsx' ? 'x.xlsx' : 'x.csv'));
      const headerRow = findHeaderRow(rows);
      const headers = (rows[headerRow - 1] ?? []).map((h) => h.trim());
      // Only a header row (or nothing): no lines to read, so nothing to map either — said at once.
      if (!rows.slice(headerRow).some((r) => r.some((v) => v.trim()))) return setStatus('failed', { fileKind, parseError: 'No transactions were found in this file.' });
      const fp = headerFingerprint(headers);
      const [m] = await withFirm(firmId, (tx) => tx.select().from(bankMappings).where(and(eq(bankMappings.firmId, firmId), eq(bankMappings.headerFingerprint, fp))).limit(1));
      const head = rows.slice(0, Math.max(headerRow - 1, 0)).flat().join(' ');
      const { detectAccountLast4 } = await import('@ledgerlens/core/statement-pdf');
      const acctLast4 = detectAccountLast4(head, s.fileName) ?? last4(s.accountMasked);
      if (m) {
        const { lines } = applyMapping(rows, { columnMap: m.columnMap, dateFormat: m.dateFormat ?? detectDateFormat([]) ?? 'DD/MM/YYYY', headerRow: m.headerRow, tz });
        // The opening always comes with the statement: printed ("Opening Balance : …"), else unwound from the first
        // row's balance when the running balance adds up. A saved layout was never balance-checked, so a file whose
        // balance does not add up is still read as before (without an opening derived from it).
        const ordered = chronological(lines);
        const printed = printedOpeningPaise(rows);
        const bc = ordered.some((l) => l.balancePaise != null) ? checkRunningBalance(ordered, printed) : null;
        const opening = printed ?? (bc?.ok ? bc.opening : null);
        parsed = { bank: m.bankName, last4: acctLast4, lines, opening, closing: bc?.ok ? bc.closing : null, checkBalance: false };
      } else {
        // No saved layout: read it by itself when the columns are clear and the running balance adds up; the layout
        // is then saved so the next statement of this bank reads the same way. Otherwise a person maps the columns.
        const auto = autoReadStatement(rows, tz);
        if (!auto) return setStatus('needs_mapping', { fileKind, parseError: null });
        const bank = detectBankFromText(`${head} ${s.fileName ?? ''}`) ?? s.bankName ?? 'Bank';
        const [saved] = await withFirm(firmId, (tx) =>
          tx.insert(bankMappings).values({ firmId, bankName: bank, headerFingerprint: fp, columnMap: auto.columnMap, dateFormat: auto.dateFormat, headerRow: auto.headerRow }).returning({ id: bankMappings.id }),
        );
        await withFirm(firmId, (tx) => tx.update(bankStatements).set({ mappingId: saved!.id }).where(eq(bankStatements.id, statementId)));
        logger.info({ firmId, statementId, bank, rows: auto.lines.length }, 'statement-intake: columns read automatically (balance adds up)');
        parsed = { bank, last4: acctLast4, lines: auto.lines, opening: auto.opening, closing: auto.closing, checkBalance: true };
      }
      if (m) await withFirm(firmId, (tx) => tx.update(bankStatements).set({ mappingId: m.id }).where(eq(bankStatements.id, statementId)));
    }

    // ------------------------------------------------------------ text PDF: bank templates + generic heuristic
    if (fileKind === 'pdf_text') {
      const { parsePdfStatement } = await import('@ledgerlens/core/statement-pdf');
      const passwords: { accountId: string | null; pw: string | null }[] = [{ accountId: null, pw: null }];
      for (const a of accounts) if (a.pdfPasswordEnc) passwords.push({ accountId: a.id, pw: safeDecrypt(a.pdfPasswordEnc) });
      // Not tried unless the file is locked: an open file is read by the first (empty) one.
      const given = passwordCandidates(caption);
      // Then the ones this client gave before, on any message.
      passwords.splice(1, 0, ...[...new Set([...given, ...known])].map((pw) => ({ accountId: null, pw })));
      let opened: string | null = null;
      let r: Awaited<ReturnType<typeof parsePdfStatement>> | null = null;
      let pwAccount: string | null = null;
      let sawWrong = false;
      for (const p of passwords) {
        if (p.accountId && !p.pw) continue;
        r = await parsePdfStatement(new Uint8Array(buf), { password: p.pw, filename: s.fileName, tz });
        if ('error' in r && (r.error === 'needs_password' || r.error === 'wrong_password')) {
          if (r.error === 'wrong_password') sawWrong = true;
          continue;
        }
        pwAccount = p.accountId;
        opened = p.pw;
        break;
      }
      if (!r || ('error' in r && (r.error === 'needs_password' || r.error === 'wrong_password'))) {
        return setStatus('needs_password', { fileKind, parseError: !sawWrong || passwords.length === 1 ? null : given.length ? 'The password in the message did not open this file.' : 'The saved password did not open this file.' });
      }
      if (opened) {
        const password = opened;
        await withFirm(firmId, async (tx) => {
          await rememberFilePassword(tx, s.clientId, [password]);
          if (s.captureId) await hideInCapture(tx, s.captureId, password);
        });
      }
      if ('error' in r) {
        // Opened, but not readable as text: its pages are read as pictures, from an unlocked copy.
        if (opened && (r.error === 'no_text' || r.error === 'not_statement')) {
          const open = await unlockedPdf(buf, opened);
          if (open) {
            buf = open;
            opened = null;
            await putObject(s.fileKey, buf, 'application/pdf');
          }
        }
        if (opened && (r.error === 'no_text' || r.error === 'not_statement')) return setStatus('failed', { fileKind, parseError: 'The password opened this file, but it could not be read as a bank statement. Send a copy without the password.' });
        if (r.error === 'no_text' || r.error === 'not_statement') fileKind = 'pdf_scanned';
        else return setStatus('failed', { fileKind, parseError: r.error === 'balance_mismatch' ? `Running balance does not add up at row ${r.row}.` : r.error });
      } else {
        parsed = { bank: r.bank, last4: r.accountLast4 ?? last4(accounts.find((a) => a.id === pwAccount)?.accountMasked), lines: r.lines, opening: r.opening, closing: r.closing, checkBalance: true };
        if (pwAccount && !s.bankAccountId) s.bankAccountId = pwAccount;
      }
    }

    // ------------------------------------------------------------ scanned PDF / photo: AI StatementExtractor (firm key)
    if (!parsed && (fileKind === 'pdf_scanned' || fileKind === 'image')) {
      const cacheKey = `${s.fileKey}.parsed.json`;
      let norm: ReturnType<typeof normalizeStatementExtraction> | null = null;
      let model: string | null = s.modelUsed;
      try {
        const cached = JSON.parse((await load(cacheKey)).toString('utf8')) as { norm: ReturnType<typeof normalizeStatementExtraction>; model: string };
        norm = { ...cached.norm, periodFrom: d(cached.norm.periodFrom), periodTo: d(cached.norm.periodTo), lines: cached.norm.lines.map((l) => ({ ...l, postedAt: new Date(l.postedAt) })) };
        model = cached.model;
      } catch {
        /* not extracted yet */
      }
      if (!norm) {
        let ex = deps.statementExtractor;
        if (!ex) {
          const keys = await withFirm(firmId, (tx) => firmKeys(tx, firmId));
          if (!keys.anthropicKey) return setStatus('awaiting_key', { fileKind, parseError: null });
          ex = createStatementExtractor({
            EXTRACTOR: (process.env.EXTRACTOR as 'anthropic' | 'mock') ?? 'mock',
            ANTHROPIC_API_KEY: keys.anthropicKey,
            model: process.env.ANTHROPIC_MODEL_STATEMENT || process.env.ANTHROPIC_MODEL_FALLBACK || 'claude-sonnet-5-5',
          });
        }
        // Read once per client and file content: the same statement uploaded again, sent on WhatsApp, or a retry after
        // the per-upload copy is gone reuses the saved read instead of paying for it again.
        const extractor = ex;
        const res = await readOnce({ firmId, clientId: s.clientId, sha256: createHash('sha256').update(buf).digest('hex'), kind: 'statement' },
          () => extractor.extract({ file: buf, mime: fileKind === 'image' ? (buf[0] === 0xff ? 'image/jpeg' : 'image/png') : 'application/pdf' }));
        if (!res.reused) await withFirm(firmId, (tx) => bumpUsage(tx, firmId, { sonnet: /sonnet|opus|fable/i.test(res.model) ? 1 : 0, haiku: /sonnet|opus|fable/i.test(res.model) ? 0 : 1, costMicroUsd: res.costMicroUsd }, { captureId: s.captureId }));
        norm = normalizeStatementExtraction(res.raw, tz);
        model = res.model;
        await putObject(cacheKey, Buffer.from(JSON.stringify({ norm, model })), 'application/json');
      }
      parsed = { bank: norm.bank, last4: norm.accountLast4, lines: norm.lines, opening: norm.opening, closing: norm.closing, model, checkBalance: true };
    }
    if (!parsed) return setStatus('failed', { fileKind, parseError: 'This file could not be read as a bank statement.' });
    if (!parsed.lines.length) return setStatus('failed', { fileKind, parseError: 'No transactions were found in this file.' });

    if (parsed.checkBalance) {
      const bc = checkRunningBalance(parsed.lines, parsed.opening);
      if (!bc.ok) return setStatus('failed', { fileKind, parseError: `Running balance does not add up at row ${bc.badRow}.`, bankName: parsed.bank ?? s.bankName });
      parsed.opening ??= bc.opening;
      parsed.closing ??= bc.closing;
    }

    // ------------------------------------------------------------ which account?
    const banks = accounts.filter((a) => a.kind === 'bank' && !a.archivedAt);
    let accountId = s.bankAccountId;
    // Last 4 digits alone are not enough: City Union XX1234 is not SBI XX1234. The bank name must agree when known.
    if (!accountId && parsed.last4) accountId = banks.find((a) => (a.last4 ?? a.accountMasked?.match(/(\d{4})\D*$/)?.[1]) === parsed!.last4 && sameBank(a.bankName, parsed!.bank))?.id ?? null;
    if (!accountId && parsed.bank) {
      const same = banks.filter((a) => norm(a.bankName) === norm(parsed!.bank));
      if (same.length === 1 && (!parsed.last4 || !same[0]!.last4)) accountId = same[0]!.id;
    }
    // New bank account: when the statement clearly shows BOTH the bank and the account number, create the account
    // automatically (audited) and carry on. Only ask a person when one of them can't be read.
    let created: { id: string; bankName: string; accountMasked: string | null } | null = null;
    // No number printed, but the file is named after one of the client's accounts ("AccountStatement_4521_Nov26"):
    // that account, when exactly one account ends in those digits.
    if (!accountId && !parsed.last4) {
      const named = banks.filter((a) => { const l4 = a.last4 ?? a.accountMasked?.match(/(\d{4})\D*$/)?.[1]; return !!l4 && new RegExp(`(^|\\D)${l4}(\\D|$)`).test(s.fileName ?? ''); });
      if (named.length === 1) accountId = named[0]!.id;
    }
    // The bank's name may come from the document's sorting when the statement reader missed it.
    const knownBank = parsed.bank ?? (s.bankName && s.bankName !== 'Unknown bank' ? s.bankName : null);
    if (!accountId && !parsed.bank && knownBank && parsed.last4) accountId = banks.find((a) => (a.last4 ?? a.accountMasked?.match(/(\d{4})\D*$/)?.[1]) === parsed!.last4 && sameBank(a.bankName, knownBank))?.id ?? null;
    // A new account is created only from what the statement itself prints (bank + number), never from a label.
    if (!accountId && parsed.bank && parsed.last4) {
      const bankName = parsed.bank;
      const last4 = parsed.last4;
      created = await withFirm(firmId, async (tx) => {
        const a = await ensureBankAccount(tx, { firmId, clientId: s.clientId, bankName, accountMasked: `XX${last4}` });
        if (a.created) await audit(tx, { firmId, action: 'bank_account.auto_create', entity: 'bank_account', entityId: a.id, meta: { from: 'statement', statementId, bankName, last4 } });
        return { id: a.id, bankName, accountMasked: `XX${last4}` };
      });
      accountId = created.id;
      logger.info({ firmId, statementId, accountId, bank: bankName, last4 }, 'statement-intake: bank account created from the statement');
    }
    if (!accountId) {
      // Never guessed: the exact thing missing is said, and the read lines are kept for when it is linked.
      const why = !parsed.last4 && !knownBank ? 'Neither the bank nor the account number is printed on this statement'
        : !parsed.last4 ? `The account number is not printed on this ${knownBank} statement` : `The bank's name is not printed for account XX${parsed.last4}`;
      return setStatus('needs_account', { fileKind, bankName: knownBank ?? s.bankName, accountMasked: parsed.last4 ? `XX${parsed.last4}` : s.accountMasked, parseError: `${why}: pick its bank account on the Bank statements page and it is read again` });
    }
    const acct = accounts.find((a) => a.id === accountId) ?? { id: accountId, bankName: created!.bankName, accountMasked: created!.accountMasked };
    const others = banks.filter((a) => a.id !== accountId && a.last4).map((a) => a.last4!);

    // ------------------------------------------------------------ insert lines (overlap-safe)
    const times = parsed.lines.map((l) => l.postedAt.getTime());
    const allHashed = withLineHashes(parsed.lines, accountId);
    const res = await withFirm(firmId, async (tx) => {
      // The same statement in another format (PDF and CSV of one month) words its narrations differently, so its line
      // hashes differ: a line already in this account on the same day, with the same amount and the same running
      // balance, is that line — not added again. Without balances, as many identical day + amount lines as already
      // exist are taken as the same ones.
      const day = (d: Date) => new Date(d.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10);
      const keyOf = (l: { postedAt: Date; debitPaise: number; creditPaise: number; balancePaise?: number | null }, withBal: boolean) =>
        `${day(l.postedAt)}|${l.debitPaise}|${l.creditPaise}|${withBal ? (l.balancePaise ?? '') : ''}`;
      const have = await tx.select({ postedAt: bankLines.postedAt, debitPaise: bankLines.debitPaise, creditPaise: bankLines.creditPaise, balancePaise: bankLines.balancePaise, statementId: bankLines.statementId })
        .from(bankLines).where(and(eq(bankLines.bankAccountId, accountId!), sql`${bankLines.statementId} <> ${statementId}`,
          sql`${bankLines.postedAt} >= ${new Date(Math.min(...times) - 86_400_000).toISOString()}::timestamptz and ${bankLines.postedAt} <= ${new Date(Math.max(...times) + 86_400_000).toISOString()}::timestamptz`));
      const pool = new Map<string, number>();
      const bump = (k: string) => pool.set(k, (pool.get(k) ?? 0) + 1);
      for (const h of have) { bump(keyOf({ ...h, debitPaise: Number(h.debitPaise), creditPaise: Number(h.creditPaise), balancePaise: h.balancePaise == null ? null : Number(h.balancePaise) }, true)); bump(keyOf({ ...h, debitPaise: Number(h.debitPaise), creditPaise: Number(h.creditPaise) }, false)); }
      const take = (k: string) => { const n = pool.get(k) ?? 0; if (!n) return false; pool.set(k, n - 1); return true; };
      const hashed = allHashed.filter((l) => {
        const withBal = l.balancePaise != null && take(keyOf(l, true));
        if (withBal) { take(keyOf(l, false)); return false; }
        return !(l.balancePaise == null && take(keyOf(l, false)));
      });
      let inserted = 0;
      for (let i = 0; i < hashed.length; i += 500) {
        const rows = await tx
          .insert(bankLines)
          .values(
            hashed.slice(i, i + 500).map((l) => {
              const ignore = ignoreReasonFor(l.narration) ?? ownTransferReason(l.narration, others);
              return { ...l, firmId, statementId, bankAccountId: accountId!, ignoreReason: ignore, matchState: ignore ? ('ignored' as const) : ('unmatched' as const) };
            }),
          )
          .onConflictDoNothing()
          .returning({ id: bankLines.id });
        inserted += rows.length;
      }
      await tx
        .update(bankStatements)
        .set({
          parseStatus: 'parsed',
          parseError: null,
          status: 'parsed',
          fileKind,
          bankAccountId: accountId,
          bankName: acct.bankName,
          accountMasked: acct.accountMasked,
          periodStart: new Date(Math.min(...times)),
          periodEnd: new Date(Math.max(...times)),
          openingBalancePaise: parsed!.opening,
          closingBalancePaise: parsed!.closing,
          rowCount: allHashed.length,
          modelUsed: parsed!.model ?? null,
        })
        .where(eq(bankStatements.id, statementId));
      return { inserted, duplicates: allHashed.length - inserted };
    });
    await docResult({ entries: res.inserted, duplicates: res.duplicates, note: `Bank statement read: ${res.inserted} new line(s)${res.duplicates ? `, ${res.duplicates} already in from an overlapping statement` : ''}; each line goes to the Ledger and to Books' bank reconciliation` });
    await enqueue('reconcile', { firmId, clientId: s.clientId, reason: 'statement-parsed' }, { jobId: `tally-${s.clientId}-${Math.floor(Date.now() / 60_000)}`, delay: 60_000 });
    // Other statements of this client that waited for an account are read again now that one is known.
    const waiting = await withFirm(firmId, (tx) => tx.select({ id: bankStatements.id }).from(bankStatements).where(and(eq(bankStatements.clientId, s.clientId), eq(bankStatements.parseStatus, 'needs_account'))));
    for (const w of waiting) await enqueue('statement-intake', { firmId, statementId: w.id }, { jobId: `stmt-${w.id}-relink-${Date.now()}` });
    await publish(firmId, { type: 'statement', statementId, clientId: s.clientId, parseStatus: 'parsed' });
    logger.info({ firmId, statementId, fileKind, ...res }, 'statement parsed');
    return { status: 'parsed', ...res };
  } catch (e) {
    const msg = String((e as Error).message ?? e);
    const permanent = /authentication_error|invalid x-api-key|credit balance|permanent/i.test(msg) || (e as { name?: string }).name === 'ExtractorPermanentError';
    if (permanent) return setStatus('failed', { parseError: msg.slice(0, 500) });
    await withFirm(firmId, (tx) => tx.update(bankStatements).set({ parseStatus: 'queued', parseError: msg.slice(0, 500) }).where(eq(bankStatements.id, statementId)));
    throw e; // transient → BullMQ retry
  }
}

const last4 = (m: string | null | undefined) => m?.match(/(\d{4})\D*$/)?.[1] ?? null;
const d = (v: unknown) => (v ? new Date(v as string) : null);
function safeDecrypt(v: string) {
  try {
    return decryptSecret(v, process.env.ENCRYPTION_KEY!);
  } catch {
    return null;
  }
}

export { MIME as STATEMENT_MIME };
