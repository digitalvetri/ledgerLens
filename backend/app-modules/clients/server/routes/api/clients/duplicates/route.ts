import { apiFirm, route } from '../../../../../../shared/server/context';
import { duplicateSets, loadClients, possibleDuplicateSets, removeDuplicateClients } from '../../../../clients';

/** "Check for duplicates": same-name copies and possible duplicates (same GSTIN, similar names). Read-only. */
export const GET = route(async () => {
  const c = await apiFirm('read');
  const rows = await c.db((tx) => loadClients(tx, c.firmId, new Date(0), new Date()));
  const exact = duplicateSets(rows);
  const possible = possibleDuplicateSets(rows);
  return Response.json({ exactSets: exact.length, copies: exact.reduce((n, s) => n + s.length - 1, 0), possibleSets: possible.length });
});

/** Keep one client per name; archive the other copies and stop reading their WhatsApp groups. */
export const POST = route(async () => {
  const c = await apiFirm('manage_clients');
  return Response.json(await c.db((tx) => removeDuplicateClients(tx, c.firmId, c.user.id)));
});
