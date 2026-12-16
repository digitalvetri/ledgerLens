/**
 * Bank statement upload + automatic matching for Data entry (Capnero addition; AuditOS only had "paste a CSV").
 *
 *   POST /companies/:id/banking/accounts/:ledgerId/statement/read        multipart `file` (+ optional `password`)
 *        Reads the bank's own file — Excel (.xlsx), CSV, a net-banking PDF, or a scanned PDF / photo (AI) — with
 *        Capnero's statement readers (@ledgerlens/core), and returns the lines for a preview. Writes nothing:
 *        the screen then imports them through the existing POST …/statement (dedupe as before).
 *   POST /companies/:id/banking/accounts/:ledgerId/statement/auto-match
 *        Links unmatched statement lines to the vouchers already in the books, only where there is no doubt:
 *          1. the line carries a voucher's reference (UTR / cheque no.) and the amount agrees, or
 *          2. exactly one voucher on this bank has the same amount within 7 days, and no other line wants it.
 *        One voucher entry is never given to two lines. Everything else is left for a person. Never creates a voucher.
 */
import { z } from 'zod'
import {
  applyMapping, checkRunningBalance, detectDateFormat, findHeaderRow, headerFingerprint, readStatement, suggestMapping,
  type StatementLine,
} from '@ledgerlens/core'
import { and, bankMappings, deCompanies, desc, eq, firms } from '@ledgerlens/db'
import { bumpUsage, firmKeys } from '@ledgerlens/server'
import { clientFilePasswords, findPdfPassword } from '@ledgerlens/server/file-passwords'
import type { Router } from './lib/router'
import { uploadSingle } from './lib/router'
import { ApiError, handler, ok } from './lib/http'
import { can, requireSession, type Session } from './lib/auth'
import { writeAudit } from './lib/audit'
import { alive, currentCtx, prisma, rawTx } from './lib/prisma'
import { toNum } from './lib/money'
import { BookkeepingBankingService } from './services/BookkeepingBankingService'
import { parse } from './routes.extended'
import { waitingCaptures } from './routes.captures'
import { reasonFor, lastAsked } from './lineReasons'

const C = '/companies/:id'
const MAX_BYTES = 20 * 1024 * 1024
const WINDOW_DAYS = 7

function requireData(s: Session) {
  if (!can(s, 'tools.audit_automation.bookkeeping.data.manage')) throw ApiError.forbidden('You do not have permission to import, export, back up or restore Tally data.')
}
function requireVoucherManage(s: Session) {
  if (!can(s, 'tools.audit_automation.bookkeeping.voucher.manage')) throw ApiError.forbidden('You do not have permission to create or alter Tally vouchers.')
}

type Kind = 'csv' | 'xlsx' | 'pdf' | 'image'
function kindOf(name: string, buf: Buffer): Kind {
  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf'
  if (buf[0] === 0x50 && buf[1] === 0x4b) return 'xlsx'
  if ((buf[0] === 0x89 && buf[1] === 0x50) || (buf[0] === 0xff && buf[1] === 0xd8)) return 'image'
  if (buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image'
  const n = name.toLowerCase()
  if (n.endsWith('.xls')) throw ApiError.unprocessable('old_excel', 'This is an old Excel file (.xls). Open it in Excel and save it as .xlsx or .csv, then upload again.')
  return 'csv'
}

export interface ReadLine { date: string; description: string; ref_number: string | null; debit_paise: number; credit_paise: number; balance_paise: number | null }
export interface ReadResult {
  kind: Kind
  method: 'columns' | 'pdf' | 'ai'
  bank: string | null
  account_last4: string | null
  lines: ReadLine[]
  from: string | null
  to: string | null
  opening_paise: number | null
  closing_paise: number | null
  balance_check: 'ok' | 'mismatch' | 'not_available'
  skipped_rows: number
  warnings: string[]
}

const istDate = (d: Date, tz: string) => d.toLocaleDateString('en-CA', { timeZone: tz })
const normBank = (b: string | null | undefined) => (b ?? '').toLowerCase().replace(/\b(bank|ltd|limited|of india|current|savings|a\/c|account|ac)\b/g, '').replace(/[^a-z]/g, '')

async function firmTz(): Promise<string> {
  const [f] = await rawTx().select({ settings: firms.settings }).from(firms).where(eq(firms.id, currentCtx().firmId))
  return (f?.settings as { timezone?: string } | undefined)?.timezone ?? 'Asia/Kolkata'
}

/** The bank's file → statement lines, with what we could check. */
export async function readStatementFile(buf: Buffer, name: string, password: string | null): Promise<ReadResult> {
  const tz = await firmTz()
  const kind = kindOf(name, buf)
  const warnings: string[] = []
  let lines: StatementLine[] = []
  let bank: string | null = null
  let last4: string | null = null
  let opening: number | null = null
  let closing: number | null = null
  let skipped = 0
  let method: ReadResult['method'] = 'columns'
  let checkBalance = false

  if (kind === 'csv' || kind === 'xlsx') {
    const { rows } = await readStatement(buf, kind === 'xlsx' ? 'statement.xlsx' : 'statement.csv')
    const headerRow = findHeaderRow(rows)
    const headers = (rows[headerRow - 1] ?? []).map((h) => h.trim())
    // A column layout the firm already mapped on the Statements page wins; otherwise the automatic guess.
    const [saved] = await rawTx().select().from(bankMappings)
      .where(and(eq(bankMappings.firmId, currentCtx().firmId), eq(bankMappings.headerFingerprint, headerFingerprint(headers))))
      .orderBy(desc(bankMappings.updatedAt)).limit(1)
    const columnMap = saved?.columnMap ?? suggestMapping(headers)
    const has = (h: string | null | undefined) => Boolean(h && headers.includes(h))
    if (!has(columnMap.date) || !has(columnMap.narration) || !(has(columnMap.debit) || has(columnMap.credit) || has(columnMap.amount))) {
      throw ApiError.unprocessable('columns_not_found', 'Could not find the date, description and amount columns in this file. Check that it is the bank statement itself (with a heading row).')
    }
    const dateCol = headers.indexOf(columnMap.date)
    const dateFormat = saved?.dateFormat ?? detectDateFormat(rows.slice(headerRow, headerRow + 60).map((r) => (r[dateCol] ?? '').trim()).filter((v) => /\d/.test(v)))
    if (!dateFormat) throw ApiError.unprocessable('date_format', 'Could not work out the date format in this file.')
    const out = applyMapping(rows, { columnMap, dateFormat, headerRow, tz })
    lines = out.lines
    skipped = out.errors.length
    bank = saved?.bankName ?? null
    checkBalance = has(columnMap.balance)
  } else if (kind === 'pdf') {
    method = 'pdf'
    const { parsePdfStatement } = await import('@ledgerlens/core/statement-pdf')
    const r = await parsePdfStatement(new Uint8Array(buf), { password, filename: name, tz })
    if ('error' in r) {
      if (r.error === 'needs_password') throw ApiError.unprocessable('needs_password', 'This PDF is password-protected. Enter its password and read it again.')
      if (r.error === 'wrong_password') throw ApiError.unprocessable('wrong_password', 'That password did not open the PDF.')
      if (r.error === 'balance_mismatch') throw ApiError.unprocessable('balance_mismatch', `The running balance does not add up at row ${r.row} — the PDF could not be read reliably.`)
      method = 'ai' // no text layer (a scan) or not recognised as a statement: read it as a picture
    } else {
      lines = r.lines
      bank = r.bank
      last4 = r.accountLast4
      opening = r.opening
      closing = r.closing
      checkBalance = true
    }
  } else {
    method = 'ai'
  }

  if (method === 'ai') {
    const { createStatementExtractor, normalizeStatementExtraction } = await import('@ledgerlens/core/statement-extractor')
    const firmId = currentCtx().firmId
    const keys = await firmKeys(rawTx(), firmId)
    if (!keys.anthropicKey && process.env.EXTRACTOR !== 'mock') {
      throw ApiError.unprocessable('ai_key_missing', 'This file is a scan or a photo, which needs the AI reader. Add your firm\'s Anthropic key in Settings, or upload the Excel / PDF downloaded from net banking.')
    }
    const ex = createStatementExtractor({
      EXTRACTOR: (process.env.EXTRACTOR as 'anthropic' | 'mock') ?? 'mock',
      ANTHROPIC_API_KEY: keys.anthropicKey ?? undefined,
      model: process.env.ANTHROPIC_MODEL_STATEMENT || process.env.ANTHROPIC_MODEL_FALLBACK || 'claude-sonnet-5-5',
    })
    const mime = kind === 'pdf' ? 'application/pdf' : buf[0] === 0xff ? 'image/jpeg' : buf[0] === 0x89 ? 'image/png' : 'image/webp'
    const res = await ex.extract({ file: buf, mime })
    const big = /sonnet|opus|fable/i.test(res.model)
    await bumpUsage(rawTx(), firmId, { sonnet: big ? 1 : 0, haiku: big ? 0 : 1, costMicroUsd: res.costMicroUsd })
    const n = normalizeStatementExtraction(res.raw, tz)
    lines = n.lines
    bank = n.bank
    last4 = n.accountLast4
    opening = n.opening
    closing = n.closing
    skipped = n.errors.length
    checkBalance = true
    warnings.push('Read by the AI reader from a scan or photo — check the totals against the paper statement.')
  }

  if (!lines.length) throw ApiError.unprocessable('no_lines', 'No transactions were found in this file.')

  let balanceCheck: ReadResult['balance_check'] = 'not_available'
  if (checkBalance && lines.some((l) => l.balancePaise !== null)) {
    const bc = checkRunningBalance(lines, opening)
    balanceCheck = bc.ok ? 'ok' : 'mismatch'
    opening ??= bc.opening
    closing ??= bc.closing
    if (!bc.ok) warnings.push(`The running balance does not add up at row ${bc.badRow} — some rows may be misread. Compare with the statement before importing.`)
  }
  if (skipped) warnings.push(`${skipped} row${skipped === 1 ? '' : 's'} could not be read (headings, totals or blank rows are normal).`)
  const sideWrong = sideMismatches(lines)
  if (sideWrong) warnings.push(`${sideWrong} line${sideWrong === 1 ? ' says' : 's say'} DR / CR in the description but the amount is in the other column — the descriptions may be misaligned with the amounts. Check against the statement before importing.`)

  const out = lines.map<ReadLine>((l) => ({
    date: istDate(l.postedAt, tz),
    description: l.narration.trim() || '(no description)',
    ref_number: l.refNo ?? l.extractedUtr ?? null,
    debit_paise: l.debitPaise,
    credit_paise: l.creditPaise,
    balance_paise: l.balancePaise,
  })).filter((l) => l.debit_paise > 0 || l.credit_paise > 0)
  const dates = out.map((l) => l.date).sort()
  return {
    kind, method, bank, account_last4: last4, lines: out,
    from: dates[0] ?? null, to: dates[dates.length - 1] ?? null,
    opening_paise: opening, closing_paise: closing ?? out[out.length - 1]?.balance_paise ?? null,
    balance_check: balanceCheck, skipped_rows: skipped, warnings,
  }
}

const daysBetween = (a: string, b: string) => Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000
/** Digits/letters only, for comparing a UTR or cheque number inside a bank's description. */
const token = (s: string | null | undefined) => (s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
/**
 * Lines whose own description marks the direction ("UPI/DR/…", "UPI/CR/…", "… DR", "… CR") against the column the
 * amount was read into. Banks print these markers, so a disagreement means the reader paired a description with the
 * wrong amount. Only counted when most marked lines agree, so a bank that uses the markers differently is not flagged.
 */
export function sideMismatches(lines: { narration: string; debitPaise: number; creditPaise: number }[]): number {
  let agree = 0, disagree = 0
  for (const l of lines) {
    const m = /[/\s-](DR|CR)[/\s-]|[/\s](DR|CR)$/i.exec(` ${l.narration} `)
    if (!m) continue
    const says = (m[1] ?? m[2])!.toUpperCase()
    const out = l.debitPaise > 0
    if ((says === 'DR') === out) agree++
    else disagree++
  }
  return disagree && agree >= disagree ? disagree : 0
}

/** A UPI / IMPS reference (12 digits) written in a voucher's narration, e.g. "UTR 669063389865". */
const utrIn = (s: string | null | undefined) => /(?<!\d)\d{12}(?!\d)/.exec(s ?? '')?.[0] ?? null

export interface AutoMatchResult {
  matched: number
  matched_by_reference: number
  matched_by_amount: number
  needs_choice: number
  not_in_books: number
  still_unmatched: number
}

/** The safe automatic matcher (see the file header). Runs inside the request's transaction. */
export async function autoMatch(session: Session, companyId: string, bankLedgerId: string): Promise<AutoMatchResult> {
  const lines = (await prisma.bookkeepingBankStatementLine.findMany({
    where: { tallyCompanyId: companyId, bankLedgerId, ...alive, status: 'unmatched' },
    select: { id: true, date: true, description: true, refNumber: true, debitPaise: true, creditPaise: true },
    orderBy: { date: 'asc' },
  })).map((l) => ({ ...l, debitPaise: toNum(l.debitPaise), creditPaise: toNum(l.creditPaise) }))
  const entries = (await prisma.bookkeepingVoucherEntry.findMany({
    where: { tallyCompanyId: companyId, ledgerId: bankLedgerId, bankStatementLineId: null, voucher: { status: 'active', deletedAt: null } },
    select: { id: true, entryType: true, amountPaise: true, voucher: { select: { date: true, referenceNumber: true, voucherNumber: true, narration: true } } },
  })).map((e) => ({ id: e.id, signed: toNum(e.entryType === 'dr' ? e.amountPaise : -e.amountPaise), date: e.voucher.date, ref: token(e.voucher.referenceNumber ?? utrIn(e.voucher.narration)) }))

  const used = new Set<string>()
  const done = new Set<string>()
  const links: { lineId: string; entryId: string; by: 'reference' | 'amount' }[] = []
  const signedOf = (l: (typeof lines)[number]) => l.creditPaise - l.debitPaise
  const candidates = (l: (typeof lines)[number]) =>
    entries.filter((e) => !used.has(e.id) && e.signed === signedOf(l) && daysBetween(e.date, l.date) <= WINDOW_DAYS)

  // 1. Reference: the voucher's UTR / cheque no. appears on the bank line, amount agrees (wider date window: a
  //    cheque can clear weeks later). Only when exactly one voucher qualifies, and it is not claimed twice.
  const refClaims = new Map<string, string[]>()
  const refPick = new Map<string, string>()
  for (const l of lines) {
    const hay = token(`${l.refNumber ?? ''} ${l.description}`)
    const hits = entries.filter((e) => e.ref.length >= 6 && e.signed === signedOf(l) && hay.includes(e.ref) && daysBetween(e.date, l.date) <= 60)
    if (hits.length === 1) {
      refPick.set(l.id, hits[0]!.id)
      refClaims.set(hits[0]!.id, [...(refClaims.get(hits[0]!.id) ?? []), l.id])
    }
  }
  for (const [lineId, entryId] of refPick) {
    if (refClaims.get(entryId)!.length !== 1) continue
    links.push({ lineId, entryId, by: 'reference' }); used.add(entryId); done.add(lineId)
  }

  // 2. Amount + date: repeat until nothing changes, since each match can make another line unambiguous.
  for (let changed = true; changed;) {
    changed = false
    const open = lines.filter((l) => !done.has(l.id))
    const want = new Map<string, number>()
    const options = new Map<string, string[]>()
    for (const l of open) {
      const c = candidates(l).map((e) => e.id)
      options.set(l.id, c)
      for (const id of c) want.set(id, (want.get(id) ?? 0) + 1)
    }
    for (const l of open) {
      const c = options.get(l.id)!
      if (c.length === 1 && want.get(c[0]!) === 1 && !used.has(c[0]!)) {
        links.push({ lineId: l.id, entryId: c[0]!, by: 'amount' }); used.add(c[0]!); done.add(l.id); changed = true
      }
    }
  }

  for (const k of links) await BookkeepingBankingService.match(session, companyId, k.lineId, k.entryId)

  const left = lines.filter((l) => !done.has(l.id))
  const needsChoice = left.filter((l) => candidates(l).length > 0).length
  return {
    matched: links.length,
    matched_by_reference: links.filter((k) => k.by === 'reference').length,
    matched_by_amount: links.filter((k) => k.by === 'amount').length,
    needs_choice: needsChoice,
    not_in_books: left.length - needsChoice,
    still_unmatched: left.length,
  }
}

export function registerDataEntryStatementFileRoutes(router: Router): void {
  router.post(
    `${C}/banking/accounts/:ledgerId/statement/read`,
    uploadSingle('file', MAX_BYTES),
    handler(async (req, res) => {
      const s = requireSession(req); requireData(s)
      if (!req.file) throw ApiError.badRequest('Choose the statement file to upload.')
      const ledger = await prisma.bookkeepingLedger.findFirst({ where: { id: req.params.ledgerId, tallyCompanyId: req.params.id, ...alive }, select: { name: true } })
      if (!ledger) throw ApiError.notFound('No such bank ledger.')
      let password = typeof req.body?.password === 'string' && req.body.password ? req.body.password : null
      // A locked PDF: the passwords this client gave on WhatsApp are tried before anyone is asked for one.
      if (!password && kindOf(req.file.originalname, req.file.buffer) === 'pdf') {
        const [co] = await rawTx().select({ clientId: deCompanies.clientId }).from(deCompanies).where(eq(deCompanies.id, req.params.id))
        const known = co?.clientId ? await clientFilePasswords(rawTx(), co.clientId) : []
        if (known.length) password = await findPdfPassword(req.file.buffer, known).catch(() => null)
      }
      const out = await readStatementFile(req.file.buffer, req.file.originalname, password)
      // A statement of another bank imported into this ledger is a common slip: warn (never block).
      if (out.bank && !normBank(ledger.name).includes(normBank(out.bank)) && !normBank(out.bank).includes(normBank(ledger.name))) {
        out.warnings.unshift(`This looks like a ${out.bank} statement, but you are importing into “${ledger.name}”.`)
      }
      ok(res, out)
    }),
  )

  // Why each unmatched line is unmatched: bank charge / screenshot waiting / missing proof (lineReasons.ts).
  router.get(`${C}/banking/accounts/:ledgerId/statement/line-reasons`, handler(async (req, res) => {
    const s = requireSession(req)
    if (!can(s, 'tools.audit_automation.bookkeeping.report.read')) throw ApiError.forbidden('You do not have permission to view this.')
    const lines = (await BookkeepingBankingService.listStatementLines(s, req.params.id, req.params.ledgerId, { status: 'unmatched' })) as unknown as { id: string; date: string; description: string; ref_number: string | null; debit_paise: number; credit_paise: number }[]
    const waiting = lines.length ? await waitingCaptures(req.params.id) : []
    const asked = await lastAsked(req.params.id)
    ok(res, { items: lines.map((l) => ({ line_id: l.id, ...reasonFor(l, waiting), asked_at: asked.get(l.id) ?? null })) })
  }))

  router.post(`${C}/banking/accounts/:ledgerId/statement/auto-match`, handler(async (req, res) => {
    const s = requireSession(req); requireVoucherManage(s)
    parse(z.object({}).passthrough(), req.body ?? {}, 'Invalid request.')
    const ledger = await prisma.bookkeepingLedger.findFirst({ where: { id: req.params.ledgerId, tallyCompanyId: req.params.id, ...alive }, select: { id: true } })
    if (!ledger) throw ApiError.notFound('No such bank ledger.')
    const out = await autoMatch(s, req.params.id, req.params.ledgerId)
    if (out.matched) {
      await writeAudit({ actorUserId: s.userId, action: 'tally.bank_auto_matched', entityType: 'TallyLedger', entityId: req.params.ledgerId, after: { company_id: req.params.id, ...out }, req })
    }
    ok(res, out)
  }))
}
