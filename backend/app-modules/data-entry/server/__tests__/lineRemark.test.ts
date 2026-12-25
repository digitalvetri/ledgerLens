import { randomUUID } from 'node:crypto'
import { beforeAll, describe, expect, it } from 'vitest'
import { and, bankAccounts, bankLines, bankStatements, captures, deCompanies, eq, firms, transactions, withFirm } from '@ledgerlens/db'
import { startHarness, uid, type Harness } from './harness'
import { syncClientToBooks } from '../autoBooks'
import { remarkBankLine } from '../bankLineRemark'
import type { FirmContext } from '../../../shared/server/context'

/** Banking → Statement → "Remark": the words close the line at once, with one voucher, whether it had a photo or not. */
let h: Harness
beforeAll(async () => { h = await startHarness() })

describe('a remark on an unmatched bank line', () => {
  it('posts and matches a line with no proof, and one whose screenshot waits in Review', async () => {
    const clientId = (await h.client(uid('Rmk'))).id
    const at = new Date('2026-11-12T06:00:00Z')
    const shot = await withFirm(h.firmId, async (tx) => {
      const [acct] = await tx.insert(bankAccounts).values({ firmId: h.firmId, clientId, bankName: 'HDFC Bank', last4: '4321' }).returning()
      const [s] = await tx.insert(bankStatements).values({ firmId: h.firmId, clientId, bankName: 'HDFC Bank', fileKey: `t/${randomUUID()}`, periodStart: at, periodEnd: at, bankAccountId: acct!.id, parseStatus: 'parsed' }).returning()
      const base = { firmId: h.firmId, clientId, txnStatus: 'success' as const, txnAt: at, accountId: acct!.id, direction: 'outflow' as const }
      const line = async (debitPaise: number, narration: string, transactionId?: string) => (await tx.insert(bankLines).values({ firmId: h.firmId, statementId: s!.id, bankAccountId: acct!.id, postedAt: at, narration, debitPaise, lineHash: randomUUID(), ...(transactionId ? { matchState: 'matched' as const, transactionId } : {}) }).returning())[0]!.id
      const own = await line(1_900, 'UPI/DR/630000000952/JIO RECH')
      await tx.insert(transactions).values({ ...base, shortId: randomUUID().slice(0, 8), reviewState: 'auto_approved', amountPaise: 1_900, narration: 'UPI/DR/630000000952/JIO RECH', source: 'statement', bankLineId: own })
      const [c] = await tx.insert(captures).values({ firmId: h.firmId, clientId, waMessageId: `t-${randomUUID()}`, messageTs: at, kind: 'image', caption: 'Package amt', imageKey: `t/${randomUUID()}.webp`, mime: 'image/webp', status: 'extracted' }).returning()
      const [t] = await tx.insert(transactions).values({ ...base, captureId: c!.id, shortId: randomUUID().slice(0, 8), reviewState: 'needs_review', validationFlags: ['LEDGER_UNCLEAR'], amountPaise: 3_000, narration: 'Package amt', payeeName: 'A Kumar', source: 'screenshot' }).returning()
      await line(3_000, 'UPI/DR/630000000953/A KUMAR', t!.id)
      // something already explained, so that the client has its Books and its bank ledger
      await tx.insert(transactions).values({ ...base, shortId: randomUUID().slice(0, 8), reviewState: 'auto_approved', amountPaise: 50_000, narration: 'rent', payeeName: 'Owner', source: 'manual' })
      return t!.id
    }, { userId: h.owner.userId })
    await syncClientToBooks(h.firmId, clientId)
    const [co] = await withFirm(h.firmId, (tx) => tx.select().from(deCompanies).where(and(eq(deCompanies.clientId, clientId), eq(deCompanies.space, 'auditos'))), { userId: h.owner.userId })
    const lines = () => h.prisma.bookkeepingBankStatementLine.findMany({ where: { tallyCompanyId: co!.id } }) as Promise<{ id: string; status: string; debitPaise: unknown }[]>
    const of = async (p: number) => (await lines()).find((l) => Number(l.debitPaise) === p)!
    expect((await lines()).map((l) => l.status)).toEqual(['unmatched', 'unmatched'])

    const [firm] = await withFirm(h.firmId, (tx) => tx.select().from(firms).where(eq(firms.id, h.firmId)), { userId: h.owner.userId })
    const c = { user: { id: h.owner.userId, name: 'T' }, firm, firmId: h.firmId, role: 'owner', db: (fn: never) => withFirm(h.firmId, fn, { userId: h.owner.userId }) } as unknown as FirmContext
    const before = await h.prisma.bookkeepingVoucher.count({ where: { tallyCompanyId: co!.id, status: 'active' } })
    for (const [paise, words] of [[1_900, 'Mobile recharge'], [3_000, 'Packing charges']] as const) {
      const r = await remarkBankLine(c, co!.id, (await of(paise)).id, words)
      expect(r).toMatchObject({ matched: true, message: null })
      expect(r.voucher).toBeTruthy()
      expect((await of(paise)).status).toBe('matched')
    }
    expect(await h.prisma.bookkeepingVoucher.count({ where: { tallyCompanyId: co!.id, status: 'active' } })).toBe(before + 2)
    const [t] = await withFirm(h.firmId, (tx) => tx.select().from(transactions).where(eq(transactions.id, shot)), { userId: h.owner.userId })
    expect(t).toMatchObject({ reviewState: 'approved', remarks: 'Packing charges' })

    // Closed: a second remark changes nothing. Another firm's company is not found.
    await expect(remarkBankLine(c, co!.id, (await of(3_000)).id, 'Again')).rejects.toThrow('already matched')
    await expect(remarkBankLine(c, randomUUID(), (await of(3_000)).id, 'Again')).rejects.toThrow('not found')
  })
})
