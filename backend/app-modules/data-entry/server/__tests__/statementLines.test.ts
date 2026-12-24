import { randomUUID } from 'node:crypto'
import { beforeAll, describe, expect, it } from 'vitest'
import { and, bankAccounts, bankLines, bankStatements, captures, deCompanies, eq, transactions, withFirm } from '@ledgerlens/db'
import { startHarness, uid, type Harness } from './harness'
import { syncClientToBooks, syncStatementLines } from '../autoBooks'
import { prisma, runWithDb } from '../lib/prisma'
import { buildClientDashboardBundle } from '../services/clientDashboardBundle'

/**
 * Six-phases Phase 3: parsed bank statement lines reach Books' bank reconciliation. A line whose Ledger entry is posted
 * (a screenshot matched to it, or the statement's own entry) is matched to that voucher's bank entry — one transaction,
 * one voucher, one reconciled line. Running the sync again adds and matches nothing twice.
 */
let h: Harness
beforeAll(async () => { h = await startHarness() })

describe('bank statement lines → Books bank reconciliation', () => {
  it('feeds every line once and matches each to its one voucher', async () => {
    const clientId = (await h.client(uid('Brs'))).id
    const at = new Date('2026-11-12T06:00:00Z')
    const { acct } = await withFirm(h.firmId, async (tx) => {
      const [acct] = await tx.insert(bankAccounts).values({ firmId: h.firmId, clientId, bankName: 'HDFC Bank', last4: '4321' }).returning()
      const [s] = await tx.insert(bankStatements).values({ firmId: h.firmId, clientId, bankName: 'HDFC Bank', fileKey: `t/${randomUUID()}`, periodStart: at, periodEnd: at, bankAccountId: acct!.id, parseStatus: 'parsed' }).returning()
      const mk = async (o: Partial<typeof transactions.$inferInsert>) => {
        const [c] = await tx.insert(captures).values({ firmId: h.firmId, clientId, waMessageId: `t-${randomUUID()}`, messageTs: at, kind: 'image', imageKey: `${h.firmId}/t/${randomUUID()}.webp`, mime: 'image/webp', status: 'extracted' }).returning()
        return (await tx.insert(transactions).values({ firmId: h.firmId, clientId, captureId: c!.id, shortId: randomUUID().slice(0, 8), reviewState: 'auto_approved', txnStatus: 'success', txnAt: at, accountId: acct!.id, ...o }).returning())[0]!.id
      }
      // A screenshot matched to line 1, and the statement's own entry for line 2 (a person named the party).
      const shot = await mk({ direction: 'outflow', amountPaise: 125_000, payeeName: 'Kumar Yarns', utr: '512300000001', source: 'screenshot' })
      const own = await mk({ direction: 'inflow', amountPaise: 300_000, narration: 'NEFT FROM ANNAI STORES', source: 'statement', partyName: 'Annai Stores' })
      await tx.insert(bankLines).values([
        { firmId: h.firmId, statementId: s!.id, bankAccountId: acct!.id, postedAt: at, narration: 'UPI/DR/512300000001/KUMAR YARNS', extractedUtr: '512300000001', debitPaise: 125_000, lineHash: `a-${s!.id}`, matchState: 'matched', transactionId: shot },
        { firmId: h.firmId, statementId: s!.id, bankAccountId: acct!.id, postedAt: at, narration: 'NEFT FROM ANNAI STORES', creditPaise: 300_000, lineHash: `b-${s!.id}`, matchState: 'matched', transactionId: own },
        { firmId: h.firmId, statementId: s!.id, bankAccountId: acct!.id, postedAt: at, narration: 'CASH DEP', creditPaise: 50_000, lineHash: `c-${s!.id}` },
      ])
      return { acct }
    }, { userId: h.owner.userId })
    expect(acct).toBeTruthy()

    const r = await syncClientToBooks(h.firmId, clientId)
    expect(r).toMatchObject({ failed: 0 })
    const [co] = await withFirm(h.firmId, (tx) => tx.select().from(deCompanies).where(and(eq(deCompanies.clientId, clientId), eq(deCompanies.space, 'auditos'))), { userId: h.owner.userId })
    const lines = await h.prisma.bookkeepingBankStatementLine.findMany({ where: { tallyCompanyId: co!.id } })
    expect(lines).toHaveLength(3)
    const byAmt = (p: number) => lines.find((l: { debitPaise: unknown; creditPaise: unknown }) => Number(l.debitPaise) === p || Number(l.creditPaise) === p)!
    expect(byAmt(125_000).status).toBe('matched')
    expect(byAmt(300_000).status).toBe('matched')
    expect(byAmt(50_000).status).toBe('unmatched') // no posted voucher for it: left for a person
    const entries = await h.prisma.bookkeepingVoucherEntry.findMany({ where: { tallyCompanyId: co!.id, NOT: { bankStatementLineId: null } } })
    expect(entries).toHaveLength(2)
    expect(new Set(entries.map((e: { bankStatementLineId: string | null }) => e.bankStatementLineId))).toEqual(new Set([byAmt(125_000).id, byAmt(300_000).id]))
    // Vouchers: one per transaction, not one for the screenshot and another for its bank line.
    const vouchers = await h.prisma.bookkeepingVoucher.findMany({ where: { tallyCompanyId: co!.id, status: 'active' } })
    expect(vouchers).toHaveLength(2)

    // The client report counts the waiting line on the bank's side, once, and not the matched ones.
    const b = await withFirm(h.firmId, (tx) => runWithDb({ tx, firmId: h.firmId, userId: h.owner.userId }, () => buildClientDashboardBundle(prisma as never, { companyId: co!.id, from: '2026-11-01', to: '2026-11-30', preparedBy: 'T', firmContact: null })), { userId: h.owner.userId })
    expect(b.bank).toHaveLength(1)
    expect(b.bank[0]!.rows).toHaveLength(2)
    expect(b.bank[0]!.lines).toEqual([{ d: '2026-11-12', part: 'CASH DEP', dr: 50_000, cr: 0 }])

    // Again: nothing added, nothing moved.
    expect(await syncStatementLines(h.firmId, clientId, co!.id)).toEqual({ added: 0, matched: 0 })
  })
})
