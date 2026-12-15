import { booksWarnings } from '../booksWarnings'
import { vouchersToCheck } from '../voucherCheck'
import { prisma, alive } from '../lib/prisma'
import { ApiError } from '../lib/http'
import type { Session } from '../lib/auth'
import { BookkeepingCompanyService } from './BookkeepingCompanyService'
import { ledgerBalances, trialBalance } from '../engine/balances'
import { stockPositions } from '../engine/inventory'
import { toNum } from '../lib/money'
import { userLabels } from '../lib/userLabel'
import { and, auditLog, desc, eq, like } from '@ledgerlens/db'
import { currentCtx, rawTx } from '../lib/prisma'

/**
 * BookkeepingAuditService — the verification surface. Audit OS exists to look
 * at other people's books; this is the part that lets an auditor look at
 * these ones.
 *
 * Two sources, both append-only:
 *   TallyVoucherRevision — every create / alter / cancel / restore of a
 *     voucher, with the before and after snapshots.
 *   AuditLog — the platform-wide actor/action/IP trail the rest of
 *     Audit OS already writes.
 *
 * Nothing in the UI deletes from either.
 */

export const BookkeepingAuditService = {
  /** Full trail for a company, newest first. */
  async trail(session: Session, companyId: string, filter: { action?: string; voucherId?: string; from?: string; to?: string; limit?: number } = {}) {
    await BookkeepingCompanyService.requireOwned(session, companyId)
    const rows = await prisma.bookkeepingVoucherRevision.findMany({
      where: {
        tallyCompanyId: companyId,
        ...(filter.action && filter.action !== 'all' ? { action: filter.action } : {}),
        ...(filter.voucherId ? { voucherId: filter.voucherId } : {}),
        ...(filter.from || filter.to
          ? { createdAt: { ...(filter.from ? { gte: new Date(filter.from + 'T00:00:00Z') } : {}), ...(filter.to ? { lte: new Date(filter.to + 'T23:59:59Z') } : {}) } }
          : {}),
      },
      include: { voucher: { select: { voucherNumber: true, voucherTypeCode: true, date: true, status: true } } },
      orderBy: { createdAt: 'desc' },
      take: Math.min(filter.limit ?? 200, 1000),
    })
    const actorIds = Array.from(new Set(rows.map((r) => r.actorUserId).filter((x): x is string => Boolean(x))))
    const actorById = await userLabels(actorIds)
    return rows.map((r) => ({
      id: r.id,
      voucher_id: r.voucherId,
      voucher_number: r.voucher.voucherNumber,
      voucher_type_code: r.voucher.voucherTypeCode,
      voucher_date: r.voucher.date,
      voucher_status: r.voucher.status,
      version: r.version,
      action: r.action,
      actor_user_id: r.actorUserId,
      actor_label: r.actorUserId ? actorById.get(r.actorUserId) ?? r.actorUserId : 'system',
      note: r.note,
      at: r.createdAt.toISOString(),
      has_before: Boolean(r.beforeJson),
      has_after: Boolean(r.afterJson),
    }))
  },

  /** The old/new comparison for one revision. */
  async revision(session: Session, companyId: string, revisionId: string) {
    await BookkeepingCompanyService.requireOwned(session, companyId)
    const r = await prisma.bookkeepingVoucherRevision.findFirst({ where: { id: revisionId, tallyCompanyId: companyId } })
    if (!r) throw ApiError.notFound('No such revision.')
    const safeParse = (s: string | null) => { if (!s) return null; try { return JSON.parse(s) as unknown } catch { return { raw: s } } }
    return {
      id: r.id, voucher_id: r.voucherId, version: r.version, action: r.action,
      at: r.createdAt.toISOString(), actor_user_id: r.actorUserId,
      before: safeParse(r.beforeJson),
      after: safeParse(r.afterJson),
    }
  },

  /** Vouchers that have been altered since they were first posted. */
  async alteredVouchers(session: Session, companyId: string, filter: { from?: string; to?: string } = {}) {
    await BookkeepingCompanyService.requireOwned(session, companyId)
    const rows = await prisma.bookkeepingVoucher.findMany({
      where: {
        tallyCompanyId: companyId, ...alive, version: { gt: 1 },
        ...(filter.from || filter.to
          ? { date: { ...(filter.from ? { gte: filter.from } : {}), ...(filter.to ? { lte: filter.to } : {}) } }
          : {}),
      },
      select: {
        id: true, voucherNumber: true, voucherTypeCode: true, date: true, status: true, version: true,
        grandTotalPaise: true, updatedAt: true, modifiedByUserId: true,
        partyLedger: { select: { name: true } },
        _count: { select: { revisions: true } },
      },
      orderBy: { updatedAt: 'desc' }, take: 500,
    })
    return rows.map((v) => ({
      voucher_id: v.id, voucher_number: v.voucherNumber, voucher_type_code: v.voucherTypeCode,
      date: v.date, status: v.status, version: v.version, revision_count: v._count.revisions,
      party_name: v.partyLedger?.name ?? null, grand_total_paise: toNum(v.grandTotalPaise),
      last_modified_at: v.updatedAt.toISOString(), last_modified_by: v.modifiedByUserId,
    }))
  },

  /** Cancelled vouchers — they are never removed, only marked. */
  async cancelledVouchers(session: Session, companyId: string, filter: { from?: string; to?: string } = {}) {
    await BookkeepingCompanyService.requireOwned(session, companyId)
    const rows = await prisma.bookkeepingVoucher.findMany({
      where: {
        tallyCompanyId: companyId, ...alive, status: 'cancelled',
        ...(filter.from || filter.to
          ? { date: { ...(filter.from ? { gte: filter.from } : {}), ...(filter.to ? { lte: filter.to } : {}) } }
          : {}),
      },
      select: {
        id: true, voucherNumber: true, voucherTypeCode: true, date: true, grandTotalPaise: true,
        cancelledAt: true, cancelledByUserId: true, cancelReason: true, partyLedger: { select: { name: true } },
      },
      orderBy: { cancelledAt: 'desc' }, take: 500,
    })
    return rows.map((v) => ({
      voucher_id: v.id, voucher_number: v.voucherNumber, voucher_type_code: v.voucherTypeCode,
      date: v.date, grand_total_paise: toNum(v.grandTotalPaise), party_name: v.partyLedger?.name ?? null,
      cancelled_at: v.cancelledAt?.toISOString() ?? null, cancelled_by: v.cancelledByUserId, reason: v.cancelReason,
    }))
  },

  /** Who did what, from the platform audit log, filtered to Tally actions. */
  async userActivity(session: Session, companyId: string, limit = 200) {
    await BookkeepingCompanyService.requireOwned(session, companyId)
    // The Capnero audit log, this firm's Data entry actions (AuditOS kept them as tally.*).
    const rows = await rawTx()
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.firmId, currentCtx().firmId), like(auditLog.action, 'tally.%')))
      .orderBy(desc(auditLog.createdAt))
      .limit(Math.min(limit, 500))
    const actorIds = Array.from(new Set(rows.map((r) => r.actorUserId).filter((x): x is string => Boolean(x))))
    const byId = await userLabels(actorIds)
    return rows.map((r) => ({
      id: r.id, action: r.action, entity_type: r.entity, entity_id: r.entityId,
      actor_label: r.actorUserId ? byId.get(r.actorUserId) ?? r.actorUserId : 'system',
      ip: r.ip, user_agent: null, at: r.createdAt.toISOString(),
    }))
  },

  /**
   * Exception report — the checks an auditor would run first. Each row is
   * a real query against the posted data, not a placeholder.
   */
  async exceptions(session: Session, companyId: string, opts: { from?: string; to?: string } = {}) {
    await BookkeepingCompanyService.requireOwned(session, companyId)
    const range = { from: opts.from ?? null, to: opts.to ?? null }
    const dateWhere = range.from || range.to
      ? { date: { ...(range.from ? { gte: range.from } : {}), ...(range.to ? { lte: range.to } : {}) } }
      : {}

    const [tb, stock, noNarration, backdated, negativeCash, cancelled, altered, unreconciled, toCheck, warnings] = await Promise.all([
      trialBalance(companyId, range),
      stockPositions(companyId, range),
      prisma.bookkeepingVoucher.count({ where: { tallyCompanyId: companyId, ...alive, status: 'active', narration: null, ...dateWhere } }),
      prisma.bookkeepingVoucher.count({
        where: { tallyCompanyId: companyId, ...alive, status: 'active', ...dateWhere },
      }),
      (async () => {
        // Static import: a dynamic import() can load a second copy of lib/prisma (its own AsyncLocalStorage) under the dev bundler.
        const rows = await ledgerBalances(companyId, range)
        return rows.filter((r) => (r.primaryGroupName === 'Cash-in-Hand' || r.primaryGroupName === 'Bank Accounts') && r.closingPaise < 0)
      })(),
      prisma.bookkeepingVoucher.count({ where: { tallyCompanyId: companyId, ...alive, status: 'cancelled', ...dateWhere } }),
      prisma.bookkeepingVoucher.count({ where: { tallyCompanyId: companyId, ...alive, version: { gt: 1 }, ...dateWhere } }),
      prisma.bookkeepingBankStatementLine.count({ where: { tallyCompanyId: companyId, ...alive, status: 'unmatched' } }),
      vouchersToCheck(companyId, range),
      booksWarnings(companyId, range.to),
    ])

    const items = [
      ...warnings,
      {
        key: 'trial_balance', label: 'Trial balance does not balance',
        severity: 'critical' as const, count: tb.totals.balanced ? 0 : 1,
        detail: tb.totals.balanced ? 'Debits equal credits.' : `Out by ₹${(Math.abs(tb.totals.differencePaise) / 100).toFixed(2)}.${tb.totals.openingDifferencePaise ? ` Opening balances differ by ₹${(Math.abs(tb.totals.openingDifferencePaise) / 100).toFixed(2)} (${tb.totals.openingDifferencePaise > 0 ? 'debit' : 'credit'} side is more): enter the missing opening, for example the owner's capital.` : ''}`,
      },
      {
        key: 'check_vouchers', label: 'Vouchers to check by hand',
        severity: 'high' as const, count: toCheck.length,
        detail: toCheck.slice(0, 5).map((v) => `${v.voucher_number} ${v.date}: ${v.why}`).join('; ') || 'None.',
      },
      {
        key: 'negative_stock', label: 'Stock items with a negative closing quantity',
        severity: 'high' as const, count: stock.filter((s) => s.negative).length,
        detail: 'Goods were issued that the books say were never received.',
      },
      {
        key: 'negative_cash', label: 'Cash or bank ledgers with a credit balance',
        severity: 'high' as const, count: negativeCash.length,
        detail: negativeCash.map((r) => r.ledgerName).join(', ') || 'None.',
      },
      {
        key: 'below_reorder', label: 'Stock items below their reorder level',
        severity: 'info' as const, count: stock.filter((s) => s.belowReorder).length, detail: 'Reordering may be due.',
      },
      {
        key: 'altered', label: 'Vouchers altered after posting',
        severity: 'medium' as const, count: altered, detail: 'Every alteration is recorded with a before/after snapshot.',
      },
      {
        key: 'cancelled', label: 'Cancelled vouchers',
        severity: 'medium' as const, count: cancelled, detail: 'Cancelled vouchers keep their number and their history.',
      },
      {
        key: 'no_narration', label: 'Posted vouchers with no narration',
        severity: 'low' as const, count: noNarration, detail: 'Narration is how a voucher explains itself at audit time.',
      },
      {
        key: 'unreconciled_bank', label: 'Unmatched bank statement lines',
        severity: 'medium' as const, count: unreconciled, detail: 'Import and match to close the bank reconciliation.',
      },
    ]
    return { period: range, voucher_count: backdated, items: items.sort((a, b) => b.count - a.count) }
  },
}
