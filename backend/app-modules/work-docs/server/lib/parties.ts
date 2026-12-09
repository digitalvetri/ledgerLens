/**
 * The party a document is for. AuditOS joins `client` (and `lead`) onto every row with Prisma includes; LedgerLens
 * clients live in the `clients` table with different column names, so rows are loaded first and the client is
 * attached here in the AuditOS shape. Leads do not exist in LedgerLens: `lead` is always null.
 */
import { and, clients, ilike, inArray, isNull, or } from '@ledgerlens/db';
import { rawTx } from '../../../data-entry/server/lib/prisma';

export interface ClientRef {
  id: string;
  clientCode: string;
  companyName: string;
  gstin: string | null;
  address: string | null;
  email: string | null;
  contactNumber: string | null;
  contactPerson: string | null;
  parentClient: null;
}

type ClientRow = typeof clients.$inferSelect;

export function clientRef(c: ClientRow): ClientRef {
  return {
    id: c.id,
    clientCode: c.code ?? '',
    companyName: c.companyName || c.name,
    gstin: c.gstin,
    address: null,
    email: c.email,
    contactNumber: c.phone,
    contactPerson: c.contactName,
    parentClient: null,
  };
}

export async function clientsByIds(ids: (string | null | undefined)[]): Promise<Map<string, ClientRef>> {
  const want = [...new Set(ids.filter((x): x is string => !!x))];
  if (!want.length) return new Map();
  const rows = await rawTx().select().from(clients).where(inArray(clients.id, want));
  return new Map(rows.map((r) => [r.id, clientRef(r)]));
}

/** Sets `row.client` (AuditOS include shape) and `row.lead = null` on each row; returns the same rows. */
export async function attachParties<T extends { clientId?: string | null }>(rows: T[]): Promise<(T & { client: ClientRef | null; lead: null })[]> {
  const m = await clientsByIds(rows.map((r) => r.clientId));
  for (const r of rows as (T & { client: ClientRef | null; lead: null })[]) {
    r.client = r.clientId ? (m.get(r.clientId) ?? null) : null;
    r.lead = null;
  }
  return rows as (T & { client: ClientRef | null; lead: null })[];
}

export async function attachParty<T extends { clientId?: string | null }>(row: T): Promise<T & { client: ClientRef | null; lead: null }>;
export async function attachParty<T extends { clientId?: string | null }>(row: T | null): Promise<(T & { client: ClientRef | null; lead: null }) | null>;
export async function attachParty<T extends { clientId?: string | null }>(row: T | null) {
  if (!row) return null;
  return (await attachParties([row]))[0];
}

/** Ids of the firm's clients whose name / registered name / code contains `q` (for the list searches). */
export async function clientIdsMatching(q: string): Promise<string[]> {
  const like = `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
  const rows = await rawTx()
    .select({ id: clients.id })
    .from(clients)
    .where(or(ilike(clients.name, like), ilike(clients.companyName, like), ilike(clients.code, like)));
  return rows.map((r) => r.id);
}

/** GET /clients — the firm's live clients in the AuditOS client-list shape the pickers read. */
export async function listClientsApi(q?: string) {
  const conds = [isNull(clients.archivedAt)];
  if (q) {
    const like = `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
    conds.push(or(ilike(clients.name, like), ilike(clients.companyName, like), ilike(clients.code, like))!);
  }
  const rows = await rawTx().select().from(clients).where(and(...conds)).orderBy(clients.name);
  const items = rows.map((c) => ({
    id: c.id,
    organisation_id: c.firmId,
    client_id: c.code ?? '',
    company_name: c.companyName || c.name,
    legal_name: c.companyName,
    business_type: null,
    contact_person: c.contactName ?? '',
    contact_number: c.phone ?? '',
    email: c.email,
    address: null,
    gstin: c.gstin,
    pan: null,
    tan: null,
    account_manager_id: '',
    account_manager: null,
    secondary_manager_id: null,
    secondary_manager: null,
    assigned_team: null,
    status: 'active',
    onboarding_date: c.createdAt.toISOString().slice(0, 10),
    notes: c.notes,
    source_lead_id: null,
    is_organization: false,
    short_name: null,
    organization_id: null,
    organization: null,
    portal_enabled: false,
    portal_invite_email: null,
    service_names: [],
    document_count: 0,
    child_client_count: 0,
    created_at: c.createdAt.toISOString(),
    updated_at: c.updatedAt.toISOString(),
    created_by: null,
    updated_by: null,
  }));
  return { items, total: items.length };
}
