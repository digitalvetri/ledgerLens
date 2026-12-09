/**
 * "Share with client": one live link per client that can be copied again; Turn off stops it; New link replaces it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeAppDb, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { resolveShare } from './share-access';
import { getClientLink, newClientLink, turnOffClientLink } from './client-link';

let firmId: string;
let ownerId: string;
let clientId: string;
const db = <T,>(fn: Parameters<typeof withFirm<T>>[1]) => withFirm(firmId, fn, { userId: ownerId });
const tokenOf = (url: string) => url.split('/c/')[1]!;

beforeAll(async () => {
  ({ firmId, ownerId } = await makeFirm());
  ({ clientId } = await makeGroup(firmId, { clientName: 'Share Link Co', name: 'SL – Accounts' }));
});
afterAll(() => closeAppDb());

describe('share with client link', () => {
  it('a client who never shared has no link', async () => {
    expect(await db((tx) => getClientLink(tx, firmId, clientId))).toBeNull();
  });

  it('a new link is on, opens, and the same link comes back every time', async () => {
    const made = await db((tx) => newClientLink(tx, firmId, ownerId, clientId));
    expect(made.on).toBe(true);
    expect(made.url).toMatch(/\/c\/[\w-]+$/);
    const again = await db((tx) => getClientLink(tx, firmId, clientId));
    expect(again?.url).toBe(made.url);
    expect((await resolveShare(tokenOf(made.url!)))?.id).toBe(made.id);
  });

  it('New link replaces the old one: the old link stops opening', async () => {
    const old = (await db((tx) => getClientLink(tx, firmId, clientId)))!;
    const fresh = await db((tx) => newClientLink(tx, firmId, ownerId, clientId));
    expect(fresh.url).not.toBe(old.url);
    expect((await db((tx) => getClientLink(tx, firmId, clientId)))?.id).toBe(fresh.id);
    expect(await resolveShare(tokenOf(old.url!))).toBeNull();
    expect((await resolveShare(tokenOf(fresh.url!)))?.id).toBe(fresh.id);
  });

  it('Turn off link: shown as off with no link to copy, and stays off', async () => {
    const cur = (await db((tx) => getClientLink(tx, firmId, clientId)))!;
    const off = await db((tx) => turnOffClientLink(tx, firmId, ownerId, clientId));
    expect(off?.on).toBe(false);
    expect(off?.url).toBeNull();
    expect((await db((tx) => getClientLink(tx, firmId, clientId)))?.on).toBe(false);
    expect(await resolveShare(tokenOf(cur.url!))).toBeNull();
  });
});
