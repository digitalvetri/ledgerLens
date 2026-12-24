import 'server-only';
import { groupShortId } from '@ledgerlens/core';
import { EvolutionError } from '@ledgerlens/core/evolution';
import { and, clientGroups, desc, eq, isNull, ne, waConnections, type Tx } from '@ledgerlens/db';
import { audit, evolution } from '@ledgerlens/server';
import { HttpError } from '../../shared/server/context';
import type { OwnerContext } from './owner';

/**
 * User login: their own WhatsApp number, linked by QR (the same /api/wa/connections as a firm), and the ONE group
 * that is read for their books. The number is personal, so the names of its other groups are shown to pick from but
 * never saved, and nothing outside the picked group is kept.
 */
const latest = async (tx: Tx, firmId: string) =>
  (await tx.select().from(waConnections).where(eq(waConnections.firmId, firmId)).orderBy(desc(waConnections.createdAt)).limit(1))[0] ?? null;

export async function ownerWhatsapp(o: OwnerContext) {
  return o.db(async (tx) => {
    const c = await latest(tx, o.firmId);
    const [g] = c
      ? await tx
          .select({ jid: clientGroups.groupJid, name: clientGroups.groupName })
          .from(clientGroups)
          .where(and(eq(clientGroups.firmId, o.firmId), eq(clientGroups.waConnectionId, c.id), eq(clientGroups.captureEnabled, true), isNull(clientGroups.leftAt)))
          .limit(1)
      : [];
    return {
      conn: c ? { id: c.id, status: c.status, phoneNumber: c.phoneNumber, qr: c.status === 'pending_qr' ? c.lastQr : null } : null,
      group: g ?? null,
    };
  });
}
export type OwnerWhatsapp = Awaited<ReturnType<typeof ownerWhatsapp>>;

async function connected(o: OwnerContext) {
  const c = await o.db((tx) => latest(tx, o.firmId));
  if (!c || c.status !== 'connected') throw new HttpError(409, 'WhatsApp is not connected');
  return c;
}
const noAnswer = () => new HttpError(502, 'WhatsApp did not answer. Try again in a minute.');

type GroupChoice = { jid: string; name: string };
const KEEP_MS = 5 * 60_000;
/** Lists being fetched or just fetched, by connection. In memory only, for a few minutes. */
const lists = new Map<string, { list: Promise<GroupChoice[]>; done: boolean }>();

function groupList(connId: string, instance: string, fresh: boolean) {
  const have = lists.get(connId);
  if (have && !(fresh && have.done)) return have.list;
  const entry = {
    done: false,
    list: evolution()
      .fetchAllGroups(instance)
      .then((gs) => gs.map((g) => ({ jid: g.id, name: g.subject || 'Group with no name' })).sort((a, b) => a.name.localeCompare(b.name))),
  };
  lists.set(connId, entry);
  const drop = () => {
    if (lists.get(connId) === entry) lists.delete(connId);
  };
  entry.list.then(() => {
    entry.done = true;
    setTimeout(drop, KEEP_MS).unref();
  }, drop);
  return entry.list;
}

/**
 * The number's groups, straight from WhatsApp; nothing is saved. A number in many groups takes over a minute, longer
 * than a web request may last, so after `waitMs` this answers null (still coming) and the screen asks again.
 */
export async function ownerGroups(o: OwnerContext, opts: { fresh?: boolean; waitMs?: number } = {}): Promise<GroupChoice[] | null> {
  const c = await connected(o);
  let timer: NodeJS.Timeout | undefined;
  const wait = new Promise<null>((r) => (timer = setTimeout(() => r(null), opts.waitMs ?? 20_000)));
  try {
    return await Promise.race([groupList(c.id, c.evolutionInstance, !!opts.fresh), wait]);
  } catch {
    throw noAnswer();
  } finally {
    clearTimeout(timer);
  }
}

/** Reads this group from now on, and stops reading any other. */
export async function pickOwnerGroup(o: OwnerContext, jid: string) {
  const conn = await connected(o);
  const g = await evolution().groupInfo(conn.evolutionInstance, jid).catch((e) => {
    if (e instanceof EvolutionError && (e.status === 404 || e.status === 400)) return null;
    throw noAnswer();
  });
  if (g?.id !== jid) throw new HttpError(404, 'This group is no longer on the linked number');
  const name = g.subject || 'Group with no name';
  await o.db(async (tx) => {
    const [old] = await tx.select({ id: clientGroups.id }).from(clientGroups).where(and(eq(clientGroups.firmId, o.firmId), eq(clientGroups.groupJid, jid))).orderBy(clientGroups.createdAt).limit(1);
    const set = { groupName: name, clientId: o.clientId, waConnectionId: conn.id, captureEnabled: true, leftAt: null };
    const id = old
      ? (await tx.update(clientGroups).set(set).where(eq(clientGroups.id, old.id)), old.id)
      : (await tx.insert(clientGroups).values({ ...set, firmId: o.firmId, groupJid: jid, joinedAt: new Date(), shortId: groupShortId() }).returning({ id: clientGroups.id }))[0]!.id;
    await tx.update(clientGroups).set({ captureEnabled: false }).where(and(eq(clientGroups.firmId, o.firmId), ne(clientGroups.id, id)));
    await audit(tx, { firmId: o.firmId, actorUserId: o.user.id, action: 'owner.wa_group', entity: 'client_group', entityId: id, meta: {} });
  });
  return { jid, name };
}
