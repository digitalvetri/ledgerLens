import { z } from 'zod';
import { and, clientGroups, clients, eq, inArray, isNull } from '@ledgerlens/db';
import { audit } from '@ledgerlens/server';
import { apiFirm, route } from '../../../../../../shared/server/context';
import { clientNameKey } from '../../../../../../clients/server/clients';

const schema = z.object({
  autoCreate: z.boolean().default(true),
  rows: z.array(
    z.object({
      groupId: z.uuid(),
      // existing client id | 'new' (create from group name) | 'new:<name>' | null (not a client)
      client: z.string().nullable(),
      captureEnabled: z.boolean(),
    }),
  ),
});

/** Saves the group → client mapping (§14.4). One group maps to exactly one client. */
export const POST = route(async (req: Request) => {
  const c = await apiFirm('manage_groups');
  const body = schema.parse(await req.json());
  const out = await c.db(async (tx) => {
    const groups = await tx.select().from(clientGroups).where(and(eq(clientGroups.firmId, c.firmId), isNull(clientGroups.leftAt), inArray(clientGroups.id, body.rows.map((r) => r.groupId))));
    const byId = new Map(groups.map((g) => [g.id, g]));
    const all = await tx.select({ id: clients.id, name: clients.name, archivedAt: clients.archivedAt }).from(clients).where(eq(clients.firmId, c.firmId));
    const existing = new Set(all.map((r) => r.id));
    // 'new' reuses an active client with the same name (case/space-insensitive) — saving the mapping twice, or
    // auto-creating for a group whose client already exists, must not create duplicate clients.
    const byName = new Map(all.filter((r) => !r.archivedAt).map((r) => [clientNameKey(r.name), r.id]));
    let created = 0;
    for (const r of body.rows) {
      const g = byId.get(r.groupId);
      if (!g) continue;
      let clientId: string | null = null;
      if (r.client === 'new' || r.client?.startsWith('new:')) {
        const name = r.client === 'new' ? g.groupName : r.client.slice(4).trim() || g.groupName;
        clientId = byName.get(clientNameKey(name)) ?? null;
        if (!clientId) {
          const [nc] = await tx.insert(clients).values({ firmId: c.firmId, name }).returning({ id: clients.id });
          clientId = nc!.id;
          existing.add(clientId);
          byName.set(clientNameKey(name), clientId);
          created++;
        }
      } else if (r.client && existing.has(r.client)) clientId = r.client;
      await tx
        .update(clientGroups)
        .set({ clientId, captureEnabled: clientId ? r.captureEnabled : false })
        .where(eq(clientGroups.id, g.id));
    }
    await audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: 'groups.map', entity: 'client_group', meta: { rows: body.rows.length, created } });
    return { saved: body.rows.length, clientsCreated: created };
  });
  return Response.json(out);
});
