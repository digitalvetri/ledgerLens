import 'server-only';
import { sql, type Tx } from '@ledgerlens/db';

export interface ClientRow {
  id: string;
  name: string;
  code: string | null;
  groups: number;
  captures: number;
  review: number;
  last_capture: Date | null;
}

export async function loadClients(tx: Tx, firmId: string, start: Date, end: Date) {
  return (await tx.execute(sql`
    select c.id, c.name, c.code,
      (select count(*)::int from client_groups g where g.client_id = c.id) as groups,
      (select count(*)::int from captures k where k.client_id = c.id and k.created_at >= ${start.toISOString()}::timestamptz and k.created_at < ${end.toISOString()}::timestamptz and k.status <> 'not_payment') as captures,
      (select count(*)::int from transactions t where t.client_id = c.id and t.review_state = 'needs_review') as review,
      (select max(k.created_at) from captures k where k.client_id = c.id) as last_capture
    from clients c where c.firm_id = ${firmId} and c.archived_at is null order by c.name`)) as unknown as ClientRow[];
}
