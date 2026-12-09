/**
 * The few Workstation reads Document formats needs, mapped onto LedgerLens.
 *
 *  - listClients: the firm's LedgerLens clients (GET /api/work-docs/clients), in the AuditOS client shape.
 *  - listLeads / assignableEmployees: LedgerLens has no leads or employees, so these are always empty.
 *  - serviceCatalog: LedgerLens has no service catalogue; always empty (quotation lines are free text).
 */
import { api } from '../../services/api';
import type { AssignableEmployee, ClientListItem, Lead, ListResponse, ServiceCatalogItem } from './types';

export interface ClientFilters {
  q?: string;
  status?: string;
  limit?: number;
  offset?: number;
  [k: string]: string | number | boolean | null | undefined;
}

function qs(params: Record<string, string | number | boolean | null | undefined>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
}

const empty = <T,>(): Promise<ListResponse<T>> => Promise.resolve({ items: [], total: 0 } as unknown as ListResponse<T>);

export const workstationApi = {
  listClients: (f: ClientFilters = {}) => api.get<ListResponse<ClientListItem>>(`/api/clients${qs({ ...f })}`),
  listLeads: (_f: Record<string, unknown> = {}) => empty<Lead>(),
  serviceCatalog: () => empty<ServiceCatalogItem>(),
  assignableEmployees: () => empty<AssignableEmployee>(),
};
