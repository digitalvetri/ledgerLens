import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { readSheets } from '@ledgerlens/core'
import { startHarness, type Harness } from './harness'
import { fileOpeningBalances } from '../autoOpenings'
import { fileAssets } from '../autoAssets'
import { findCompany, inBooks } from '../autoBooks'
import { postVoucher } from '../engine/posting'

/**
 * Digital Vetri pack — the REAL opening balances (30-09-2026) and the REAL fixed asset register, as printed: straight
 * line depreciation for Oct and Nov from cost ÷ life (the month of purchase counts, the month of sale does not), and the
 * laser printer's sale on 20-11 through its ordinary sales invoice moved to the asset with the loss on sale.
 * The register's columns are taken as printed (what the AI read copies), so no AI is needed.
 */
const PACK = join(__dirname, '../../../../../test-data/Digital-Vetri-Complete-Test-Pack')
const RUN = existsSync(PACK)
let h: Harness
beforeAll(async () => { if (RUN) h = await startHarness() })

const sheet = async (rel: string) => (await readSheets(readFileSync(join(PACK, rel)), rel))[0]!.rows.map((r) => r.map((c) => String(c ?? '')))

describe.skipIf(!RUN)('DV pack: fixed asset register → depreciation and the printer sale', () => {
  it('posts the expected depreciation and the loss on sale, once', async () => {
    const c = await h.client('Digital Vetri assets')
    const open = await sheet('02_OPENING_BALANCES/Opening balances as on 30.09.2026.xlsx')
    const r0 = await fileOpeningBalances(h.firmId, c.id, 'Digital Vetri', [{ rows: open }], 'trial_balance', '2026-09-30', true)
    expect(r0.state, r0.note).toBe('set')
    const co = (await findCompany(h.firmId, c.id))!
    const led = async () => h.prisma.bookkeepingLedger.findMany({ where: { tallyCompanyId: co.id } })
    const groups = await h.prisma.bookkeepingGroup.findMany({ where: { tallyCompanyId: co.id } })
    const salesGroup = groups.find((g: { name: string }) => /^sales accounts?$/i.test(g.name))!
    const debtors = groups.find((g: { name: string }) => g.name === 'Sundry Debtors')!
    const have = async (name: string, groupId: string) => (await led()).find((l: { name: string }) => l.name === name) ?? h.prisma.bookkeepingLedger.create({ data: { tallyCompanyId: co.id, name, groupId } })
    const sales = await have('Sales', salesGroup.id)
    const buyer = await have('Sri Murugan Traders', debtors.id)
    // The printer's sales invoice as the Books hold it (taxable 8,000), and a voucher on 30-11 (the month has closed).
    await inBooks(h.firmId, async () => {
      await postVoucher(co.id, { voucherTypeCode: 'sales', date: '2026-11-20', referenceNumber: 'DV/26-27/111', narration: 'Laser printer (used) sold · printer sale invoice', entries: [
        { ledgerId: buyer.id, entryType: 'dr', amountPaise: 800_000 }, { ledgerId: sales.id, entryType: 'cr', amountPaise: 800_000 }] }, null)
      await postVoucher(co.id, { voucherTypeCode: 'sales', date: '2026-11-30', referenceNumber: 'DV/26-27/112', narration: 'AMC', entries: [
        { ledgerId: buyer.id, entryType: 'dr', amountPaise: 100 }, { ledgerId: sales.id, entryType: 'cr', amountPaise: 100 }] }, null)
    })

    const rows = await sheet('18_FIXED_ASSETS/Fixed asset register.xlsx')
    const head = rows.findIndex((r) => r.includes('Description'))
    const col = (n: string) => rows[head]!.findIndex((x) => x.startsWith(n))
    const assets = rows.slice(head + 1).filter((r) => r[col('Description')]).map((r) => ({
      name: r[col('Description')]!, block: r[col('Block')]!, cost: r[col('Cost')]!, life_months: r[col('Life')]!, acquired: r[col('Put to use')]!,
      acc_dep: r[col('Acc dep')]!, status: r[col('Status')]!, opening: '', additions: '', deletions: '', rate: '', depreciation: '', closing: '',
    }))
    const facts = { as_of: '30-09-2026', period_from: '', method: '', method_note: rows[0]!.join(' '), assets, disposals: [] }
    const r1 = await fileAssets(h.firmId, c.id, 'dv-register', facts as never)
    expect(r1.state, r1.note).toBe('posted')

    const ledgers = await led()
    const byId = new Map(ledgers.map((l: { id: string; name: string }) => [l.id, l.name]))
    const vouchers = await h.prisma.bookkeepingVoucher.findMany({ where: { tallyCompanyId: co.id, status: 'active' }, include: { entries: true } })
    const sum = (ledger: string, side: 'dr' | 'cr', ref: RegExp) => vouchers.filter((v: { referenceNumber: string | null }) => ref.test(v.referenceNumber ?? ''))
      .flatMap((v: { entries: { ledgerId: string; entryType: string; amountPaise: bigint | number }[] }) => v.entries)
      .filter((e: { ledgerId: string; entryType: string }) => byId.get(e.ledgerId) === ledger && e.entryType === side)
      .reduce((n: number, e: { amountPaise: bigint | number }) => n + Number(e.amountPaise), 0)
    expect(sum('Depreciation', 'dr', /^DEP-/)).toBe(3_077_777) // 30,777.77
    expect(sum('Accumulated Depreciation - Computers', 'cr', /^DEP-/)).toBe(2_694_443) // 26,944.43
    expect(sum('Accumulated Depreciation - Furniture', 'cr', /^DEP-/)).toBe(383_334) // 3,833.34
    expect(sum('Loss on Sale of Assets', 'dr', /^SALE-/)).toBe(644_447) // 6,444.47
    expect(sum('Computers & Peripherals', 'cr', /^SALE-/)).toBe(4_000_000) // the printer's cost leaves the block
    expect(sum('Accumulated Depreciation - Computers', 'dr', /^SALE-/)).toBe(2_555_553) // 24,444.42 + Oct 1,111.11
    expect(sum('Sales', 'dr', /^SALE-/)).toBe(800_000) // the price moves from Sales to the asset

    // Read again: nothing twice.
    const n = vouchers.length
    await fileAssets(h.firmId, c.id, 'dv-register-again', facts as never)
    expect(await h.prisma.bookkeepingVoucher.count({ where: { tallyCompanyId: co.id, status: 'active' } })).toBe(n)
  })
})
