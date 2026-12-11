import { randomUUID } from 'node:crypto'
import { beforeAll, describe, expect, it } from 'vitest'
import { bankAccounts, captures, clientDocuments, clients, deCompanies, eq, transactions, withFirm } from '@ledgerlens/db'
import { startHarness, uid, type Harness } from './harness'

/** Deleting a client's Books deletes everything that client has (as Clear data); nobody else's data is touched. */
let h: Harness
const db = <T,>(fn: Parameters<typeof withFirm<T>>[1]) => withFirm(h.firmId, fn, { userId: h.owner.userId })

async function company(clientId?: string) {
  const r = await h.api('/companies', { method: 'POST', body: { name: uid('Del Co'), books_begin_from: '2026-04-01', ...(clientId ? { client_id: clientId } : {}) } })
  expect(r.status, JSON.stringify(r.body)).toBe(201)
  return r.body.data.id as string
}

/** A client with a photo read into the Ledger, a typed entry, an uploaded document and a bank account. */
async function seeded() {
  const { id } = await h.client()
  await db(async (tx) => {
    const [cap] = await tx.insert(captures).values({ firmId: h.firmId, clientId: id, status: 'extracted', waMessageId: uid('wa'), messageTs: new Date('2026-12-11') }).returning({ id: captures.id })
    const txn = () => ({ firmId: h.firmId, clientId: id, shortId: randomUUID().slice(0, 8), reviewState: 'approved' as const, amountPaise: 300000, txnAt: new Date('2026-12-11') })
    await tx.insert(transactions).values([{ ...txn(), captureId: cap!.id }, { ...txn(), source: 'manual' as const }])
    await tx.insert(clientDocuments).values({ firmId: h.firmId, clientId: id, fileName: 'reg.xlsx', fileKey: uid('no/such/key') })
    await tx.insert(bankAccounts).values({ firmId: h.firmId, clientId: id, bankName: 'Test Bank' })
  })
  return id
}
const left = (clientId: string) => db(async (tx) => ({
  captures: (await tx.select().from(captures).where(eq(captures.clientId, clientId))).length,
  entries: (await tx.select().from(transactions).where(eq(transactions.clientId, clientId))).length,
  documents: (await tx.select().from(clientDocuments).where(eq(clientDocuments.clientId, clientId))).length,
  accounts: (await tx.select().from(bankAccounts).where(eq(bankAccounts.clientId, clientId))).length,
  books: (await tx.select().from(deCompanies).where(eq(deCompanies.clientId, clientId))).length,
  client: (await tx.select({ id: clients.id }).from(clients).where(eq(clients.id, clientId))).length,
}))
// accounts: Test Bank plus the Cash account every client gets
const ALL = { captures: 1, entries: 2, documents: 1, accounts: 2, books: 1, client: 1 }

beforeAll(async () => { h = await startHarness() })

describe('deleting a Books company', () => {
  it("wipes its client's data but keeps the client, and leaves other clients alone", async () => {
    const a = await seeded()
    const b = await seeded()
    const co = await company(a)
    await company(b)
    const r = await h.api(`/companies/${co}`, { method: 'DELETE' })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body.data.cleared).toMatchObject({ photos: 1, documents: 1, entries: 2, bankAccounts: 2, booksCompanies: 1 })
    expect(r.body.data.fileKeys).toBeUndefined()
    expect(await left(a)).toEqual({ captures: 0, entries: 0, documents: 0, accounts: 0, books: 0, client: 1 })
    expect(await left(b)).toEqual(ALL)
  })

  it('a company with no client deletes only itself', async () => {
    const a = await seeded()
    await company(a)
    const co = await company()
    const r = await h.api(`/companies/${co}`, { method: 'DELETE' })
    expect(r.status).toBe(200)
    expect(r.body.data.cleared).toBeNull()
    expect(await left(a)).toEqual(ALL)
  })

  it('someone who may not manage clients cannot delete it', async () => {
    const a = await seeded()
    const co = await company(a)
    const viewer = await h.member('viewer')
    expect((await h.api(`/companies/${co}`, { method: 'DELETE', as: viewer })).status).toBe(403)
    expect(await left(a)).toEqual(ALL)
  })
})
