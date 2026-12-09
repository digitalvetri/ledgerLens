/**
 * Who may use what, from GET /api/tools (the server decides from the member's LedgerLens role; the source project
 * read the role in the browser). While that answer is loading every card shows as usable — the server still
 * refuses an upload or a run the member may not make.
 */
import { useQuery } from '@tanstack/react-query';
import { toolsApi } from './api';

export function useToolAccess() {
  const q = useQuery({ queryKey: ['tools', 'registry'], queryFn: toolsApi.registry, staleTime: 60_000 });
  const byId = new Map((q.data?.tools ?? []).map((t) => [t.id, t]));
  return {
    loaded: q.data !== undefined,
    me: q.data?.me ?? null,
    canSeeDocuments: q.data?.can_see_documents ?? true,
    permitted: (toolId: string) => byId.get(toolId)?.permitted ?? true,
  };
}
