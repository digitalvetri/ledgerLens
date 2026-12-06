import 'server-only';
import { and, asc, clientGroups, clients, eq, isNull, waConnections, type Tx } from '@ledgerlens/db';

export async function loadGroupMapping(tx: Tx, firmId: string) {
  const groups = await tx
    .select({
      id: clientGroups.id,
      name: clientGroups.groupName,
      clientId: clientGroups.clientId,
      captureEnabled: clientGroups.captureEnabled,
      botIsAdmin: clientGroups.botIsAdmin,
      connectionId: clientGroups.waConnectionId,
      connectionStatus: waConnections.status,
    })
    .from(clientGroups)
    .innerJoin(waConnections, eq(waConnections.id, clientGroups.waConnectionId))
    // Groups the number has left (see syncGroups) are not listed.
    .where(and(eq(clientGroups.firmId, firmId), isNull(clientGroups.leftAt)))
    .orderBy(asc(clientGroups.groupName));
  const cl = await tx
    .select({ id: clients.id, name: clients.name })
    .from(clients)
    .where(and(eq(clients.firmId, firmId), isNull(clients.archivedAt)))
    .orderBy(asc(clients.name));
  const conns = await tx.select({ id: waConnections.id, status: waConnections.status }).from(waConnections).where(eq(waConnections.firmId, firmId));
  return { groups, clients: cl, connectionId: conns.find((c) => c.status === 'connected')?.id ?? null };
}
export type GroupMapping = Awaited<ReturnType<typeof loadGroupMapping>>;
