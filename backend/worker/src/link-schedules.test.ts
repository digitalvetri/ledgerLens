/** "Send automatically on WhatsApp" (real Postgres + RLS; WhatsApp replaced by a stand-in: nothing is really sent). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clients, closeAppDb, eq, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { runLinkSchedules } from './processors/link-schedules';

let firmId = '';
beforeAll(async () => { ({ firmId } = await makeFirm()); });
// Test clients never keep a schedule: the real worker must not try them later.
afterAll(async () => { await withFirm(firmId, (tx) => tx.update(clients).set({ linkWaEvery: null }).where(eq(clients.firmId, firmId))); await closeAppDb(); });
const at = (ist: string) => new Date(`${ist}+05:30`);
const row = async (id: string) => (await withFirm(firmId, (tx) => tx.select().from(clients).where(eq(clients.id, id))))[0]!;

describe('scheduled report link', () => {
  it('sends on the day once, records it, and next month again', async () => {
    const { clientId } = await makeGroup(firmId, { clientName: 'Link Shop' });
    await withFirm(firmId, (tx) => tx.update(clients).set({ linkWaEvery: 1, linkWaDay: 5, linkWaFrom: '2030-12-01' }).where(eq(clients.id, clientId)));
    const sent: string[] = [];
    const send = async (_f: string, c: string) => { sent.push(c); return { messageId: 'm', groupId: 'g' }; };
    await runLinkSchedules(at('2030-12-04T10:00:00'), send, [firmId]);
    expect(sent.filter((c) => c === clientId)).toHaveLength(0);
    await runLinkSchedules(at('2030-12-05T10:00:00'), send, [firmId]);
    await runLinkSchedules(at('2030-12-05T11:00:00'), send, [firmId]);
    expect(sent.filter((c) => c === clientId)).toHaveLength(1);
    expect((await row(clientId)).linkWaLastSent).toBe('2030-12-05');
    await runLinkSchedules(at('2031-01-05T09:30:00'), send, [firmId]);
    expect(sent.filter((c) => c === clientId)).toHaveLength(2);
  });

  it('a failed send is noted on the client and not retried every hour', async () => {
    const { clientId } = await makeGroup(firmId, { clientName: 'No Group Shop' });
    await withFirm(firmId, (tx) => tx.update(clients).set({ linkWaEvery: 3, linkWaDay: 5, linkWaFrom: '2030-12-01' }).where(eq(clients.id, clientId)));
    let tries = 0;
    const send = async (_f: string, c: string) => { if (c === clientId) tries++; throw new Error('WhatsApp is not connected'); };
    await runLinkSchedules(at('2030-12-05T10:00:00'), send, [firmId]);
    await runLinkSchedules(at('2030-12-05T11:00:00'), send, [firmId]);
    expect(tries).toBe(1);
    expect((await row(clientId)).linkWaLastError).toBe('2030-12-05: WhatsApp is not connected');
  });

  it('turned off: nothing is sent', async () => {
    const { clientId } = await makeGroup(firmId, { clientName: 'Off Shop' });
    await withFirm(firmId, (tx) => tx.update(clients).set({ linkWaEvery: null, linkWaDay: 5, linkWaFrom: '2030-12-01' }).where(eq(clients.id, clientId)));
    const sent: string[] = [];
    await runLinkSchedules(at('2030-12-05T10:00:00'), async (_f, c) => { sent.push(c); return { messageId: 'm', groupId: 'g' }; }, [firmId]);
    expect(sent).not.toContain(clientId);
  });
});
