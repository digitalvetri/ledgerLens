/** User login · WhatsApp: only the picked group is saved and read; other groups on the number are never kept. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { clientGroups, clients, closeAppDb, eq, firms, waConnections, withFirm } from '@ledgerlens/db';
import { makeFirm } from '@ledgerlens/db/testkit';
import { EvolutionClient, EvolutionError } from '@ledgerlens/core/evolution';
import { syncGroups } from '@ledgerlens/server';
import type { OwnerContext } from './owner';
import { ownerGroups, ownerWhatsapp, pickOwnerGroup } from './whatsapp';

const n = Date.now();
const bills = { id: `1${n}1@g.us`, subject: 'Shop bills' };
const family = { id: `1${n}2@g.us`, subject: 'Family' };
const shop2 = { id: `1${n}3@g.us`, subject: 'Bills 2' };
let live = [family, bills, shop2];
const fetchAll = vi.spyOn(EvolutionClient.prototype, 'fetchAllGroups').mockImplementation(async () => live as never);
vi.spyOn(EvolutionClient.prototype, 'groupInfo').mockImplementation(async (_n, jid) => {
  const g = live.find((x) => x.id === jid);
  if (!g) throw new EvolutionError(404, {}, 'findGroupInfos');
  return g as never;
});
const invite = vi.spyOn(EvolutionClient.prototype, 'inviteCode').mockResolvedValue('CODE' as never);
vi.spyOn(EvolutionClient.prototype, 'isAdmin').mockResolvedValue(true);

let firmId: string, ownerId: string, clientId: string, connId: string;
const ctx = () =>
  ({ firmId, clientId, user: { id: ownerId, name: 'Meena', email: 'm@test.local' }, firm: { kind: 'user' }, db: <T,>(fn: (tx: Parameters<Parameters<typeof withFirm>[1]>[0]) => Promise<T>) => withFirm(firmId, fn) }) as unknown as OwnerContext;
const saved = () => withFirm(firmId, (tx) => tx.select().from(clientGroups).where(eq(clientGroups.firmId, firmId)));
const connect = (status: 'connected' | 'pending_qr') =>
  withFirm(firmId, async (tx) => (await tx.insert(waConnections).values({ firmId, evolutionInstance: `t_${firmId}_${Math.random()}`, webhookSecret: 'x', status, ownerJid: '919800000000@s.whatsapp.net' }).returning({ id: waConnections.id }))[0]!.id);

beforeAll(async () => {
  ({ firmId, ownerId } = await makeFirm({ name: 'Meena Stores' }));
  clientId = await withFirm(firmId, async (tx) => {
    await tx.update(firms).set({ kind: 'user' }).where(eq(firms.id, firmId));
    return (await tx.insert(clients).values({ firmId, name: 'Meena Stores' }).returning({ id: clients.id }))[0]!.id;
  });
});
afterAll(closeAppDb);

describe('User login WhatsApp', () => {
  it('before linking there is nothing, and groups cannot be listed', async () => {
    expect(await ownerWhatsapp(ctx())).toEqual({ conn: null, group: null });
    await expect(ownerGroups(ctx())).rejects.toMatchObject({ status: 409 });
  });
  it('linking and listing groups saves none of them', async () => {
    connId = await connect('connected');
    await syncGroups(firmId, connId);
    expect((await ownerGroups(ctx()))!.map((g) => g.name)).toEqual(['Bills 2', 'Family', 'Shop bills']);
    expect(await saved()).toHaveLength(0);
    expect(invite).not.toHaveBeenCalled();
  });
  it('a slow list is fetched once: the screen is told to ask again, then gets it', async () => {
    let send!: () => void;
    fetchAll.mockClear();
    fetchAll.mockImplementationOnce(() => new Promise((r) => (send = () => r(live as never))));
    expect(await ownerGroups(ctx(), { fresh: true, waitMs: 20 })).toBeNull();
    expect(await ownerGroups(ctx(), { waitMs: 20 })).toBeNull();
    send();
    expect(await ownerGroups(ctx())).toHaveLength(3);
    expect(fetchAll).toHaveBeenCalledTimes(1);
  });
  it('a failed list says so, and the next try starts again', async () => {
    fetchAll.mockRejectedValueOnce(new Error('timeout'));
    await expect(ownerGroups(ctx(), { fresh: true })).rejects.toMatchObject({ status: 502 });
    expect(await ownerGroups(ctx())).toHaveLength(3);
  });
  it('the picked group goes to the business; picking another stops the first', async () => {
    await pickOwnerGroup(ctx(), bills.id);
    expect(await saved()).toMatchObject([{ groupJid: bills.id, clientId, captureEnabled: true }]);
    await pickOwnerGroup(ctx(), shop2.id);
    expect((await saved()).filter((g) => g.captureEnabled).map((g) => g.groupJid)).toEqual([shop2.id]);
    await pickOwnerGroup(ctx(), bills.id);
    expect((await saved()).filter((g) => g.captureEnabled).map((g) => g.groupJid)).toEqual([bills.id]);
    expect(await saved()).toHaveLength(2);
    expect((await ownerWhatsapp(ctx())).group).toEqual({ jid: bills.id, name: 'Shop bills' });
  });
  it('a group that is not on the number is refused', async () => {
    await expect(pickOwnerGroup(ctx(), '999@g.us')).rejects.toMatchObject({ status: 404 });
  });
  it('a new number in the same group keeps reading it, and still saves no other group', async () => {
    await new Promise((r) => setTimeout(r, 5));
    connId = await connect('connected');
    await syncGroups(firmId, connId);
    expect((await ownerWhatsapp(ctx())).group?.name).toBe('Shop bills');
    expect((await saved()).map((g) => g.groupJid)).not.toContain(family.id);
  });
  it('a number that is not in the group reads nothing until a group is picked', async () => {
    live = [family];
    await syncGroups(firmId, connId);
    expect((await ownerWhatsapp(ctx())).group).toBeNull();
  });
});
