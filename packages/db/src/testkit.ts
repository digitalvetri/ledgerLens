/**
 * Test fixtures against the real local Postgres (RLS on). Uses only the app role + definer functions,
 * exactly like production code paths.
 */
import { randomUUID } from 'node:crypto';
import { appDb, withFirm } from './client';
import { system } from './system';
import { clientGroups, clients, firms, user, waConnections } from './schema';
import { eq } from 'drizzle-orm';
import { encryptSecret } from '@ledgerlens/core/crypto';

export async function makeUser(name = 'Test User', email = `u-${randomUUID().slice(0, 8)}@test.local`) {
  const id = randomUUID();
  await appDb().insert(user).values({ id, name, email, emailVerified: true });
  return { id, name, email };
}

export async function makeFirm(opts: { name?: string; ownerId?: string; anthropicKeyEnc?: string | null } = {}) {
  const owner = opts.ownerId ? { id: opts.ownerId } : await makeUser();
  const slug = `t-${randomUUID().slice(0, 8)}`;
  const firmId = await system.createFirm({ name: opts.name ?? `Firm ${slug}`, slug, userId: owner.id });
  // Test firms get an (encrypted) placeholder AI key by default — the mock extractor ignores its value; pass null
  // to test the missing-key path.
  const anthropicKeyEnc = opts.anthropicKeyEnc === undefined ? encryptSecret('sk-ant-test-placeholder', process.env.ENCRYPTION_KEY!) : opts.anthropicKeyEnc;
  await withFirm(firmId, (tx) => tx.update(firms).set({ onboardedAt: new Date(), anthropicKeyEnc, anthropicKeyHint: anthropicKeyEnc ? 'test' : null }).where(eq(firms.id, firmId)));
  return { firmId, ownerId: owner.id, slug };
}

export async function makeGroup(firmId: string, opts: { name?: string; jid?: string; connectionId?: string; clientName?: string; webhookSecretEnc?: string; botIsAdmin?: boolean; inviteCode?: string | null } = {}) {
  return withFirm(firmId, async (tx) => {
    let connectionId = opts.connectionId;
    if (!connectionId) {
      const [c] = await tx
        .insert(waConnections)
        .values({ firmId, evolutionInstance: `test_${randomUUID().slice(0, 12)}`, webhookSecret: opts.webhookSecretEnc ?? 'v1.x', status: 'connected', phoneNumber: '+919800000210', ownerJid: '919800000210@s.whatsapp.net' })
        .returning();
      connectionId = c!.id;
    }
    const [cl] = await tx.insert(clients).values({ firmId, name: opts.clientName ?? opts.name ?? 'Ravi Textiles' }).returning();
    const [g] = await tx
      .insert(clientGroups)
      .values({
        firmId,
        clientId: cl!.id,
        waConnectionId: connectionId,
        groupJid: opts.jid ?? `1203630${Math.floor(Math.random() * 1e10)}@g.us`,
        groupName: opts.name ?? 'Ravi Textiles – Accounts',
        shortId: randomUUID().slice(0, 4),
        captureEnabled: true,
        botIsAdmin: opts.botIsAdmin ?? false,
        inviteCode: opts.inviteCode ?? null,
      })
      .returning();
    return { connectionId, clientId: cl!.id, groupId: g!.id, groupJid: g!.groupJid };
  });
}
