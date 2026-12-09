/** Clients page: duplicate detection + "Remove duplicates" — against the real DB with RLS. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clientGroups, clients, closeAppDb, eq, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { duplicateSets, loadClients, loadRemovedClients, looseNameKey, possibleDuplicateSets, removeDuplicateClients } from './clients';

let firmId: string;
let ownerId: string;
const all = () => withFirm(firmId, (tx) => loadClients(tx, firmId, new Date(0), new Date()));
const emptyClient = (name: string) => withFirm(firmId, async (tx) => (await tx.insert(clients).values({ firmId, name }).returning({ id: clients.id }))[0]!.id);

beforeAll(async () => {
  ({ firmId, ownerId } = await makeFirm());
});
afterAll(() => closeAppDb());

describe('duplicate clients', () => {
  it('keeps the copy with the group, removes the rest, and stops reading removed copies’ groups', async () => {
    const emptyFun = await emptyClient('Fun group'); // older, no group — like a first auto-create run
    const fun = await makeGroup(firmId, { clientName: 'Fun group', name: 'Fun group' });
    const evo = await makeGroup(firmId, { clientName: 'Evolution', name: 'Evolution', connectionId: fun.connectionId });
    const evoSecond = await makeGroup(firmId, { clientName: '  evolution ', name: 'Evolution (old)', connectionId: fun.connectionId }); // same name, other case/spaces
    const unique = await makeGroup(firmId, { clientName: 'Anand Hardware', name: 'Anand', connectionId: fun.connectionId });

    const sets = duplicateSets(await all());
    expect(sets.map((s) => s.length)).toEqual([2, 2]);
    expect(sets.find((s) => s[0]!.name === 'Fun group')![0]!.id).toBe(fun.clientId); // has the group → kept
    expect(sets.find((s) => s[0]!.name.trim().toLowerCase() === 'evolution')![0]!.id).toBe(evo.clientId); // tie → oldest kept

    const { removed } = await withFirm(firmId, (tx) => removeDuplicateClients(tx, firmId, ownerId));
    expect(removed.map((r) => r.id).sort()).toEqual([emptyFun, evoSecond.clientId].sort());

    const active = (await all()).map((r) => r.id).sort();
    expect(active).toEqual([fun.clientId, evo.clientId, unique.clientId].sort());

    // The removed copy's WhatsApp group is unmapped with capture off (no longer read); kept groups untouched.
    const groups = await withFirm(firmId, (tx) => tx.select().from(clientGroups).where(eq(clientGroups.firmId, firmId)));
    const g = (id: string) => groups.find((x) => x.id === id)!;
    expect(g(evoSecond.groupId)).toMatchObject({ clientId: null, captureEnabled: false });
    expect(g(evo.groupId)).toMatchObject({ clientId: evo.clientId, captureEnabled: true });
    expect(g(fun.groupId)).toMatchObject({ clientId: fun.clientId, captureEnabled: true });

    // Listed on the Removed tab with the kept copy's name.
    const rem = await withFirm(firmId, (tx) => loadRemovedClients(tx, firmId));
    expect(rem.find((r) => r.id === emptyFun)).toMatchObject({ name: 'Fun group', kept_name: 'Fun group' });
    expect(rem.find((r) => r.id === evoSecond.clientId)).toMatchObject({ kept_name: 'Evolution' });

    // Nothing left to remove.
    expect(duplicateSets(await all())).toEqual([]);
    expect((await withFirm(firmId, (tx) => removeDuplicateClients(tx, firmId, ownerId))).removed).toEqual([]);
  });
});

describe('possible duplicates (check for duplicates)', () => {
  const row = (id: string, name: string, gstin: string | null = null) => ({ id, name, gstin, groups: 0, txns: 0, created_at: new Date('2026-01-01') });

  it('loose name key ignores suffixes, punctuation and plurals', () => {
    expect(looseNameKey('Ravi Textiles Pvt. Ltd.')).toBe(looseNameKey('ravi textile'));
    expect(looseNameKey('M/s Kovai Traders & Co')).toBe(looseNameKey('Kovai Trader'));
    expect(looseNameKey('Anand Hardware')).not.toBe(looseNameKey('Anand Hardwares Mart'));
  });

  it('finds similar names and same GSTIN, but not exact same-name copies (listed separately)', () => {
    const sets = possibleDuplicateSets([
      row('a', 'Ravi Textiles'),
      row('b', 'Ravi Textiles Pvt Ltd'),
      row('c', 'Lens', '33AAACL1234K1Z5'),
      row('d', 'Lens Optics', '33aaacl1234k1z5'),
      row('e', 'Kovai Traders'),
      row('f', 'kovai  traders'),
      row('g', 'Anand Hardware'),
    ]);
    expect(sets.map((s) => [s.reason, s.rows.map((r) => r.id).sort()])).toEqual([
      ['gstin', ['c', 'd']],
      ['similar_name', ['a', 'b']],
    ]);
  });
});
