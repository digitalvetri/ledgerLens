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

  /** Businesses whose Kanakku data is due to be fetched. */
  kanakkuDue: async (db: Db = appDb()) =>
    (await rows<{ firm_id: string; client_id: string }>(db, sql`select * from ll_kanakku_due()`)).map((r) => ({ firmId: r.firm_id, clientId: r.client_id })),

  listFirmIds: async (includeCancelled = false, db: Db = appDb()) =>
    (await rows<{ id: string }>(db, sql`select ll_list_firm_ids(${includeCancelled}) as id`)).map((r) => r.id),

  adminFirmOverview: (period: string, db: Db = appDb()) =>
    rows<Row>(db, sql`select * from ll_admin_firm_overview(${period})`),

  adminSetFirmStatus: async (firmId: string, status: 'active' | 'suspended', db: Db = appDb()) => {
    await db.execute(sql`select ll_admin_set_firm_status(${firmId}::uuid, ${status}::firm_status)`);
  },

  adminUserMemberships: (userId: string, db: Db = appDb()) =>
    rows<{ membership_id: string; firm_id: string; firm_name: string; firm_status: string; role: UserMembership['role']; status: string; created_at: Date }>(
      db,
      sql`select * from ll_admin_user_memberships(${userId})`,
    ),

  adminUserFirmSummary: (db: Db = appDb()) =>
    rows<{ user_id: string; firms: number; firm_names: string }>(db, sql`select * from ll_admin_user_firm_summary()`),

  adminPlatformStats: async (period: string, db: Db = appDb()) =>
    (
      await rows<{ users: number; banned: number; firms: number; suspended: number; wa_connected: number; captures_month: number; ai_cost_micro_usd: string }>(
        db,
        sql`select * from ll_admin_platform_stats(${period})`,
      )
    )[0]!,

  platformAudit: async (e: { actorUserId: string; action: string; entity: string; entityId?: string | null; meta?: Record<string, unknown> }, db: Db = appDb()) => {
    await db.execute(sql`select ll_platform_audit(${e.actorUserId}, ${e.action}, ${e.entity}, ${e.entityId ?? null}, ${JSON.stringify(e.meta ?? {})}::jsonb)`);
  },

  adminPlatformAuditLog: (limit = 200, db: Db = appDb()) =>
    rows<{ id: string; actor: string | null; actor_email: string | null; action: string; entity: string; entity_id: string | null; meta: Record<string, unknown>; created_at: string | Date }>(
      db,
      sql`select * from ll_admin_platform_audit(${limit})`,
    ),

  adminDeleteFirm: async (firmId: string, db: Db = appDb()) => {
    await db.execute(sql`select ll_admin_delete_firm(${firmId}::uuid)`);
  },

  adminSetFlag: async (key: string, enabled: boolean, description: string | null, db: Db = appDb()) => {
    await db.execute(sql`select ll_admin_set_flag(${key}, ${enabled}, ${description})`);
  },

  /** The value must already be encrypted. */
  adminSetSecret: async (key: string, valueEnc: string, hint: string, db: Db = appDb()) => {
    await db.execute(sql`select ll_admin_set_secret(${key}, ${valueEnc}, ${hint})`);
  },

  firmExists: async (firmId: string, db: Db = appDb()) =>
    (await rows<{ ok: boolean }>(db, sql`select ll_admin_firm_exists(${firmId}::uuid) as ok`))[0]!.ok,

};
