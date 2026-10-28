/**
 * Typed wrappers around the SECURITY DEFINER functions in sql/rls.sql — the only sanctioned RLS bypasses.
 * Each answers one narrow question for a path that has no firm context yet.
 */
import { sql } from 'drizzle-orm';
import { appDb, type Db } from './client';

type Row = Record<string, unknown>;
const rows = async <T>(db: Db, q: ReturnType<typeof sql>) => (await db.execute(q)) as unknown as T[];

export interface UserMembership {
  firm_id: string;
  firm_name: string;
  firm_slug: string;
  role: 'owner' | 'admin' | 'staff' | 'viewer';
  status: string;
}

export const system = {
  userMemberships: (userId: string, db: Db = appDb()) =>
    rows<UserMembership>(db, sql`select * from ll_user_memberships(${userId})`),

  waConnectionLookup: async (connectionId: string, db: Db = appDb()) =>
    (
      await rows<{ firm_id: string; webhook_secret: string; evolution_instance: string }>(
        db,
        sql`select * from ll_wa_connection_lookup(${connectionId}::uuid)`,
      )
    )[0],

  inviteLookup: async (tokenHash: string, db: Db = appDb()) =>
    (
      await rows<{
        membership_id: string;
        firm_id: string;
        firm_name: string;
        invite_email: string;
        role: UserMembership['role'];
        expires_at: Date;
      }>(db, sql`select * from ll_invite_lookup(${tokenHash})`)
    )[0],

  createFirm: async (p: { name: string; slug: string; userId: string }, db: Db = appDb()) =>
    (await rows<{ id: string }>(db, sql`select ll_create_firm(${p.name}, ${p.slug}, ${p.userId}) as id`))[0]!.id,

  listFirmIds: async (includeCancelled = false, db: Db = appDb()) =>
    (await rows<{ id: string }>(db, sql`select ll_list_firm_ids(${includeCancelled}) as id`)).map((r) => r.id),

  adminFirmOverview: (period: string, db: Db = appDb()) =>
    rows<Row>(db, sql`select * from ll_admin_firm_overview(${period})`),

  adminSetFirmStatus: async (firmId: string, status: 'active' | 'suspended', db: Db = appDb()) => {
    await db.execute(sql`select ll_admin_set_firm_status(${firmId}::uuid, ${status}::firm_status)`);
  },

  adminSetFlag: async (key: string, enabled: boolean, description: string | null, db: Db = appDb()) => {
    await db.execute(sql`select ll_admin_set_flag(${key}, ${enabled}, ${description})`);
  },

  firmExists: async (firmId: string, db: Db = appDb()) =>
    (await rows<{ ok: boolean }>(db, sql`select ll_admin_firm_exists(${firmId}::uuid) as ok`))[0]!.ok,

};
