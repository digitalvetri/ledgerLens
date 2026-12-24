import { EvolutionClient, EvolutionError } from '@ledgerlens/core/evolution';
import { encryptSecret, groupShortId } from '@ledgerlens/core';
import { and, clientGroups, clients, eq, firms, isNull, notInArray, waConnections, withFirm, type Tx } from '@ledgerlens/db';
import { logger } from './logger';

export function evolution(): EvolutionClient {
  return new EvolutionClient({ baseUrl: process.env.EVOLUTION_BASE_URL!, apiKey: process.env.EVOLUTION_GLOBAL_API_KEY! });
}

export const webhookUrl = (connectionId: string) =>
  `${process.env.EVOLUTION_WEBHOOK_BASE_URL ?? process.env.APP_URL}/api/webhooks/evolution/${connectionId}`;

export interface SyncResult {
  total: number;
  /** Groups of this connection the number is no longer in: marked left, unmapped from Map groups, capture off. */
  left: number;
  created: number;
  remapped: number;
  admin: number;
}

/**
 * Pulls the groups the linked number is in and upserts client_groups.
 * Ban-survival (§7): if the same group_jid is already mapped under another connection of this firm
 * (old/banned number), the existing row is moved to this connection, keeping its client mapping and history.
 *
 * A User login links a personal number: only the group it picked is kept up to date. Its other groups are never saved,
 * and no invite codes are fetched.
 */
export async function syncGroups(firmId: string, connectionId: string, opts: { autoCreateClients?: boolean } = {}): Promise<SyncResult> {
  const { conn, known } = await withFirm(firmId, async (tx) => {
    const [conn] = await tx.select().from(waConnections).where(eq(waConnections.id, connectionId));
    const [firm] = await tx.select({ kind: firms.kind }).from(firms).where(eq(firms.id, firmId));
    const known = firm?.kind === 'user' ? new Set((await tx.select({ jid: clientGroups.groupJid }).from(clientGroups).where(eq(clientGroups.firmId, firmId))).map((g) => g.jid)) : null;
    return { conn, known };
  });
  if (!conn) throw new Error('connection not found');
  const evo = evolution();
  const groups = await evo.fetchAllGroups(conn.evolutionInstance);
  const res: SyncResult = { total: groups.length, left: 0, created: 0, remapped: 0, admin: 0 };

  for (const g of groups) {
    if (known && !known.has(g.id)) continue;
    let admin = false;
    let invite: string | null = null;
    if (conn.ownerJid && !known) {
      try {
        admin = await evo.isAdmin(conn.evolutionInstance, g.id, conn.ownerJid, conn.ownerLid);
        if (admin) invite = await evo.inviteCode(conn.evolutionInstance, g.id);
      } catch (e) {
        if (!(e instanceof EvolutionError && e.status === 404)) logger.warn({ err: String(e), group: g.id }, 'admin/invite check failed');
        admin = false;
      }
    }
    if (admin) res.admin++;
    await withFirm(firmId, async (tx) => {
      const [existing] = await tx
        .select()
        .from(clientGroups)
        .where(and(eq(clientGroups.firmId, firmId), eq(clientGroups.groupJid, g.id)))
        .orderBy(clientGroups.createdAt)
        .limit(1);
      const inviteEnc = invite ? encryptSecret(invite, process.env.ENCRYPTION_KEY!) : null;
      const common = {
        groupName: g.subject || existing?.groupName || g.id,
        botIsAdmin: admin,
        inviteCode: inviteEnc,
        inviteFetchedAt: invite ? new Date() : null,
      };
      if (existing) {
        if (existing.waConnectionId !== connectionId) res.remapped++;
        await tx.update(clientGroups).set({ ...common, waConnectionId: connectionId, leftAt: null }).where(eq(clientGroups.id, existing.id));
      } else {
        const clientId = opts.autoCreateClients ? await createClientFor(tx, firmId, common.groupName) : null;
        await tx.insert(clientGroups).values({
          ...common,
          firmId,
          clientId,
          waConnectionId: connectionId,
          groupJid: g.id,
          joinedAt: new Date(),
          shortId: groupShortId(),
          captureEnabled: opts.autoCreateClients ? true : false,
        });
        res.created++;
      }
    });
  }
  // Groups saved earlier that this number is no longer in (it left, or they never existed in WhatsApp): mark them left
  // so Map groups stops listing them and saving it cannot create clients for them. Their history is kept.
  // An empty fetch is treated as a bad answer, not as "left every group".
  if (groups.length) {
    const gone = await withFirm(firmId, (tx) =>
      tx
        .update(clientGroups)
        .set({ leftAt: new Date(), captureEnabled: false })
        .where(and(eq(clientGroups.firmId, firmId), eq(clientGroups.waConnectionId, connectionId), isNull(clientGroups.leftAt), notInArray(clientGroups.groupJid, groups.map((g) => g.id))))
        .returning({ id: clientGroups.id }),
    );
    res.left = gone.length;
  }
  return res;
}

async function createClientFor(tx: Tx, firmId: string, name: string) {
  const [c] = await tx.insert(clients).values({ firmId, name }).returning({ id: clients.id });
  return c!.id;
}
