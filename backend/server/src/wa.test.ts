/** Group sync: groups the linked number is no longer in are marked left (and come back if it rejoins). */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { clientGroups, closeAppDb, eq, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';

let live: { id: string; subject: string }[] = [];
vi.mock('@ledgerlens/core/evolution', () => {
  class EvolutionError extends Error {
    status = 500;
  }
  class EvolutionClient {
    async fetchAllGroups() {
      return live;
    }
    async isAdmin() {
      return false;
    }
    async inviteCode() {
      return null;
    }
  }
  return { EvolutionClient, EvolutionError };
});

const { syncGroups } = await import('./wa');

let firmId: string;
beforeAll(async () => {
  ({ firmId } = await makeFirm());
});
afterAll(() => closeAppDb());

describe('syncGroups', () => {
  it('marks groups the number is not in as left, with capture off; a rejoined group is listed again', async () => {
    const real = await makeGroup(firmId, { name: 'Lens', jid: `1203${Date.now()}1@g.us`, clientName: 'Lens' });
    const sample = await makeGroup(firmId, { name: 'Kovai Traders', jid: `1203${Date.now()}2@g.us`, clientName: 'Kovai', connectionId: real.connectionId });
    const row = async (id: string) => (await withFirm(firmId, (tx) => tx.select().from(clientGroups).where(eq(clientGroups.id, id))))[0]!;
    const jid = async (id: string) => (await row(id)).groupJid;

    live = [{ id: await jid(real.groupId), subject: 'Lens' }];
    const res = await syncGroups(firmId, real.connectionId);
    expect(res).toMatchObject({ total: 1, left: 1, created: 0 });
    expect(await row(sample.groupId)).toMatchObject({ captureEnabled: false });
    expect((await row(sample.groupId)).leftAt).not.toBeNull();
    expect((await row(real.groupId)).leftAt).toBeNull();

    // An empty answer from WhatsApp is not "left every group".
    live = [];
    expect((await syncGroups(firmId, real.connectionId)).left).toBe(0);
    expect((await row(real.groupId)).leftAt).toBeNull();

    // The number rejoins the sample group: it is listed again.
    live = [{ id: await jid(real.groupId), subject: 'Lens' }, { id: await jid(sample.groupId), subject: 'Kovai Traders' }];
    await syncGroups(firmId, real.connectionId);
    expect((await row(sample.groupId)).leftAt).toBeNull();
  });
});
