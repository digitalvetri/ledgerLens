/**
 * Books and the old Data entry keep separate companies: neither lists, opens or name-clashes with the other's.
 */
import { beforeAll, expect, it } from 'vitest'
import type { Session } from '../lib/auth'
import { BookkeepingCompanyService as Co } from '../services/BookkeepingCompanyService'
import { startHarness, type Harness } from './harness'

let h: Harness
beforeAll(async () => { h = await startHarness() })

it('companies stay in their own section', async () => {
  const dataEntry: Session = h.owner.session
  const auditos: Session = { ...h.owner.session, space: 'auditos' }
  await h.run(async () => {
    const old = await Co.create(dataEntry, { name: 'Same Name', booksBeginFrom: '2026-04-01' })
    // Books starts empty and cannot open the Data entry company.
    expect((await Co.listForOrg(auditos)).map((c) => c.id)).not.toContain(old.id)
    await expect(Co.get(auditos, old.id)).rejects.toThrow(/No such company/)
    await expect(Co.requireOwned(auditos, old.id)).rejects.toThrow(/No such company/)
    // The same name is allowed in the other section.
    const neu = await Co.create(auditos, { name: 'Same Name', booksBeginFrom: '2026-04-01' })
    expect((await Co.listForOrg(auditos)).map((c) => c.id)).toEqual([neu.id])
    expect((await Co.listForOrg(dataEntry)).map((c) => c.id)).toContain(old.id)
    expect((await Co.listForOrg(dataEntry)).map((c) => c.id)).not.toContain(neu.id)
  })
})
