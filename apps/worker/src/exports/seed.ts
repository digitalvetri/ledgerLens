/** Test/bench seeding for exports. Uses the owner role (DATABASE_ADMIN_URL) for fast bulk inserts. */
import { randomUUID } from 'node:crypto';
import { encryptSecret, groupShortId, shortId } from '@ledgerlens/core';
import {
  captures,
  clientGroups,
  clients,
  createDb,
  DEFAULT_FIRM_SETTINGS,
  eq,
  firms,
  transactionEdits,
  transactions,
  user,
  waConnections,
  type Db,
} from '@ledgerlens/db';

export interface SeedGroup {
  name: string;
  rows: number;
  botIsAdmin?: boolean;
  inviteCode?: string;
  /** every row's sender is an @lid (no phone) */
  lidSenders?: boolean;
  /** put rows outside the period (→ group has zero activity in period) */
  outOfPeriod?: boolean;
}

export function ownerDb() {
  return createDb(process.env.DATABASE_ADMIN_URL!, { max: 4 });
}

let utrSeq = 100_000_000;
const nextUtr = () => `33${String(utrSeq++).padStart(10, '0')}`;

export async function seedFirm(db: Db, opts: { groups: SeedGroup[]; includeGroupLink?: boolean; period?: string }) {
  const key = process.env.ENCRYPTION_KEY!;
  const slug = `exp-test-${shortId(6).toLowerCase()}`;
  const [firm] = await db
    .insert(firms)
    .values({ name: 'Sharma & Associates', slug, settings: { ...DEFAULT_FIRM_SETTINGS, include_group_link_in_exports: !!opts.includeGroupLink } })
    .returning();
  const firmId = firm!.id;
  const userId = `u_${randomUUID()}`;
  await db.insert(user).values({ id: userId, name: 'Kavya S', email: `${userId}@example.test` });
  const [conn] = await db
    .insert(waConnections)
    .values({ firmId, evolutionInstance: `test_${shortId(10)}`, webhookSecret: encryptSecret('s', key), status: 'connected', phoneNumber: '+919800000210' })
    .returning();
  const groups: { id: string; name: string; shortId: string; clientId: string }[] = [];
  const base = Date.UTC(2026, 9, 2, 4, 30); // 2 Oct 2026 10:00 IST
  for (const [gi, g] of opts.groups.entries()) {
    const [client] = await db.insert(clients).values({ firmId, name: g.name.replace(/[^\p{L}\p{N} ]/gu, '').trim() || `Client ${gi}` }).returning();
    const [grp] = await db
      .insert(clientGroups)
      .values({
        firmId,
        clientId: client!.id,
        waConnectionId: conn!.id,
        groupJid: `1203630${gi}${shortId(6)}@g.us`,
        groupName: g.name,
        shortId: groupShortId(),
        botIsAdmin: !!g.botIsAdmin,
        inviteCode: g.inviteCode ? encryptSecret(g.inviteCode, key) : null,
      })
      .returning();
    groups.push({ id: grp!.id, name: g.name, shortId: grp!.shortId, clientId: client!.id });
    const BATCH = 500;
    for (let off = 0; off < g.rows; off += BATCH) {
      const capRows: (typeof captures.$inferInsert)[] = [];
      const txnRows: (typeof transactions.$inferInsert)[] = [];
      for (let i = off; i < Math.min(g.rows, off + BATCH); i++) {
        const capId = randomUUID();
        const at = new Date((g.outOfPeriod ? Date.UTC(2026, 7, 10) : base) + i * 37 * 60_000 + gi * 1000);
        const reviewState = i % 10 === 7 ? 'needs_review' : i % 23 === 11 ? 'duplicate' : i % 31 === 13 ? 'rejected' : 'auto_approved';
        capRows.push({
          id: capId,
          firmId,
          clientId: client!.id,
          clientGroupId: grp!.id,
          waMessageId: `MSG${gi}_${i}_${shortId(4)}`,
          senderJid: g.lidSenders ? `2735${i}@lid` : `9198765${String(i).padStart(5, '0')}@s.whatsapp.net`,
          senderPhone: g.lidSenders ? null : `+9198765${String(i).padStart(5, '0')}`,
          senderName: g.lidSenders ? 'Suresh' : `Staff ${i % 4}`,
          messageTs: new Date(at.getTime() + 120_000),
          caption: i % 3 === 0 ? `Inv ${2200 + i}` : null,
          imageKey: `${firmId}/${client!.id}/2026/10/${capId}.jpg`,
          status: 'extracted',
        });
        txnRows.push({
          firmId,
          clientId: client!.id,
          clientGroupId: grp!.id,
          captureId: capId,
          shortId: shortId(8),
          amountPaise: 1_000_00 + ((i * 7919) % 50_000) * 100 + 50,
          txnAt: at,
          utr: reviewState === 'duplicate' || reviewState === 'rejected' ? null : nextUtr(),
          provider: (['gpay', 'phonepe', 'paytm', 'bhim', 'bank_app'] as const)[i % 5],
          txnStatus: 'success',
          payerName: 'Ravi Textiles',
          payeeName: `Supplier ${i % 9}`,
          payeeVpa: `supplier${i % 9}@okicici`,
          remarks: i % 4 === 0 ? `Inv ${2200 + i}` : null,
          direction: i % 3 === 1 ? 'inflow' : 'outflow',
          reviewState,
          reconState: i % 17 === 5 ? 'unmatched' : 'unreconciled',
          overallConfidence: 0.97,
          modelUsed: 'mock',
        });
      }
      if (capRows.length) {
        await db.insert(captures).values(capRows);
        const inserted = await db.insert(transactions).values(txnRows).returning({ id: transactions.id });
        if (off === 0 && inserted[0])
          await db.insert(transactionEdits).values({ firmId, transactionId: inserted[0].id, userId, field: 'payee_name', oldValue: 'Suplier', newValue: 'Supplier 0', createdAt: new Date(base + 3600_000) });
      }
    }
  }
  return { firmId, slug, userId, groups, period: opts.period ?? '2026-10' };
}

export async function cleanupFirm(db: Db, firmId: string, userId: string) {
  await db.delete(firms).where(eq(firms.id, firmId));
  await db.delete(user).where(eq(user.id, userId));
}
