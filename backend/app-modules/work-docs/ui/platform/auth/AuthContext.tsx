/**
 * The signed-in member, as the ported AuditOS screens read it (`useAuth().session.role.code`).
 * LedgerLens signs people in itself; this only asks the Document formats API who is asking and in which role.
 */
import { createContext, useContext, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../services/api';

export interface Session {
  user: { id: string; name: string | null; email: string | null };
  role: { code: string; name: string };
  firm: { id: string; name: string | null };
  employee: null;
}

interface AuthState {
  session: Session | null;
  loading: boolean;
}

const Ctx = createContext<AuthState>({ session: null, loading: true });

export function AuthProvider({ children }: { children: ReactNode }) {
  const q = useQuery({ queryKey: ['work-docs', 'me'], queryFn: () => api.get<Session>('/api/work-docs/me'), staleTime: 5 * 60_000 });
  return <Ctx.Provider value={{ session: q.data ?? null, loading: q.isLoading }}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthState {
  return useContext(Ctx);
}
