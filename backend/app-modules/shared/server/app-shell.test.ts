/** The bell: months with no bank statement (real Postgres). */
import { afterAll, describe, expect, it, vi } from 'vitest';
import { bankStatements, clients, closeAppDb, deCompanies, eq, withFirm } from '@ledgerlens/db';
import { makeFirm } from '@ledgerlens/db/testkit';
import type { FirmContext } from './context';

vi.mock('server-only', () => ({}));
const { loadAppShell } = await import('./app-shell');
afterAll(closeAppDb);

const bell = async (firmId: string) => {
  const c = { firmId, db: <T,>(fn: (tx: Parameters<Parameters<typeof withFirm>[1]>[0]) => Promise<T>) => withFirm(firmId, fn) } as unknown as FirmContext;
  return (await loadAppShell(c)).notifications.filter((n) => n.id.startsWith('months-'));
};
const client = (firmId: string, name: string, periods: [string, string][], archivedAt: Date | null = null) => withFirm(firmId, async (tx) => {
  const id = (await tx.insert(clients).values({ firmId, name, archivedAt }).returning({ id: clients.id }))[0]!.id;
  await tx.insert(deCompanies).values({ firmId, clientId: id, name, space: 'auditos', booksBeginFrom: '2026-04-01' } as never);
  for (const [a, b] of periods) await tx.insert(bankStatements).values({ firmId, clientId: id, bankName: 'HDFC Bank', fileKey: `t/${name}/${a}`, parseStatus: 'parsed', periodStart: new Date(`${a}T00:00:00+05:30`), periodEnd: new Date(`${b}T00:00:00+05:30`) } as never);
  return id;
});

describe('bell: months with no bank statement', () => {
  it('one line per client, this firm only; complete, archived and statement-less clients are not named', async () => {
    const { firmId } = await makeFirm(), other = await makeFirm();
    const late = await client(firmId, 'Lotus Tiles', [['2026-09-01', '2026-09-30'], ['2026-11-01', '2026-11-30']]);
    await client(firmId, 'Cedar Homes', [['2026-04-01', '2026-10-31']]);
    await client(firmId, 'Old Client', [['2026-09-01', '2026-09-30']], new Date());
    await client(firmId, 'Cash Shop', []);
    await client(other.firmId, 'Their Client', [['2026-09-01', '2026-09-30']]);
    expect(await bell(firmId)).toEqual([{ id: `months-${late}`, title: 'Lotus Tiles', body: 'No bank statement for Apr 2026 to Aug 2026, Oct 2026. Books are incomplete for these months', href: `/clients/${late}?tab=statements` }]);
    // The missing statements arrive: the line goes away by itself.
    await withFirm(firmId, (tx) => tx.update(bankStatements).set({ periodStart: new Date('2026-04-01T00:00:00+05:30'), periodEnd: new Date('2026-10-31T00:00:00+05:30') }).where(eq(bankStatements.fileKey, 't/Lotus Tiles/2026-09-01')));
    expect(await bell(firmId)).toEqual([]);
  });
});
