import 'server-only';
import { and, eq, inArray, sql, transactions } from '@ledgerlens/db';
import type { OwnerMissing } from '../../clients/shared/missing';
import { ownerAlerts } from '../../owner/server/alerts';
import type { OwnerContext } from '../../owner/server/owner';
import { questionCount } from '../../owner/server/questions';
import { HttpError } from '../../shared/server/context';
import { loadMissing } from './clientMissing';

/** User login · What is missing: the firm's own list for a client (same rules), with what the bell says of files. Reads only. */
export async function ownerMissing(o: OwnerContext): Promise<OwnerMissing> {
  const [d, files, questions] = [await loadMissing(o, o.clientId), (await ownerAlerts(o, 0)).filter((a) => a.id !== 'kanakku'), await questionCount(o)];
  if (!d) throw new HttpError(404, 'not found');
  const m = d.missing;
  const ids = [...[...m.suppliers, ...m.customers, ...m.which, ...m.expenses].flatMap((g) => g.lines), ...m.tax, ...m.cash, ...m.returned, ...m.unnamed].map((l) => l.id);
  // A bank line is asked here and counted in Questions too: only the rest are doubts of their own.
  const [own] = ids.length ? await o.db((tx) => tx.select({ n: sql<number>`count(*)::int` }).from(transactions).where(and(eq(transactions.firmId, o.firmId), eq(transactions.clientId, o.clientId), inArray(transactions.id, ids)))) : [{ n: 0 }];
  return { ...d, files, doubts: Math.max(0, questions - (own?.n ?? 0)) };
}
