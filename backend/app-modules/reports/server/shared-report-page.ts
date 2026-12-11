import 'server-only';
import { and, deCompanies, eq, inArray, isNull, withFirm } from '@ledgerlens/db';
import { shareGate, recordView, resolveShare } from './share-access';

/** Public client link behind a token: inactive, login or PIN needed, or ready to show the client's Client dashboard (the view is counted). */
export async function loadSharedReport(token: string) {
  const l = await resolveShare(token);
  if (!l) return { state: 'inactive' } as const;
  const gate = await shareGate(l);
  if (gate !== 'open') return { state: gate } as const;
  const ready = l.clientId
    ? (await withFirm(l.firmId, (tx) => tx.select({ id: deCompanies.id }).from(deCompanies).where(and(eq(deCompanies.firmId, l.firmId), eq(deCompanies.clientId, l.clientId!), eq(deCompanies.active, true), inArray(deCompanies.space, ['auditos', 'data_entry']), isNull(deCompanies.deletedAt))).limit(1))).length > 0
    : false;
  await recordView(l);
  return { state: 'ok', ready } as const;
}
