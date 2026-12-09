import 'server-only';
import { Suspense } from 'react';
import type { FirmContext } from '../../shared/server/context';
import { loadClientStatements, type StatementsSP } from '../server/client-statements-page';
import { ClientStatements } from './client-statements';

export type { StatementsSP };

/** The client's statements by bank (files, lines, upload). Also embedded as the Statements tab in Bookkeeping. */
export async function ClientStatementsSection({ c, clientId, sp, embedded = false }: { c: FirmContext; clientId: string; sp: StatementsSP; embedded?: boolean }) {
  const d = await loadClientStatements(c, clientId, sp);
  if (!d) return null;
  return (
    <Suspense>
      <ClientStatements {...d} canAct={c.can('reconcile')} embedded={embedded} />
    </Suspense>
  );
}
