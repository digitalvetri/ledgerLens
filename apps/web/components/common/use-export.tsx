'use client';
import * as React from 'react';
import { useToast } from '@ledgerlens/ui';
import { useLive } from '@/components/shell/live';
import { api } from '@/lib/fetch';

/** Request an export, follow progress over SSE (poll fallback), then download via the signed route. */
export function useExport() {
  const toast = useToast();
  const [busy, setBusy] = React.useState(false);
  const [progress, setProgress] = React.useState<{ id: string; done: number; total: number } | null>(null);
  const waiting = React.useRef<{ id: string; resolve: () => void } | null>(null);

  useLive((e) => {
    if (e.type !== 'export' || e.exportId !== waiting.current?.id) return;
    setProgress({ id: e.exportId, done: e.done, total: e.total });
    if (e.status === 'ready' || e.status === 'failed') waiting.current.resolve();
  });

  const start = React.useCallback(
    async (body: { scope: 'group' | 'client' | 'all_groups'; kind: 'xlsx' | 'csv' | 'zip'; period: string; groupId?: string; clientId?: string; embedThumbnails?: boolean }) => {
      setBusy(true);
      try {
        const { id } = await api<{ id: string }>('/api/exports', { json: body });
        setProgress({ id, done: 0, total: 0 });
        await new Promise<void>((resolve) => {
          waiting.current = { id, resolve };
          const poll = setInterval(async () => {
            const s = await api<{ status: string; done: number; total: number }>(`/api/exports/${id}`).catch(() => null);
            if (s) setProgress({ id, done: s.done, total: s.total });
            if (s && (s.status === 'ready' || s.status === 'failed')) {
              clearInterval(poll);
              resolve();
            }
          }, 2000);
        });
        const s = await api<{ status: string; error?: string }>(`/api/exports/${id}`);
        if (s.status === 'ready') window.location.href = `/api/exports/${id}/download`;
        else toast({ text: `Export failed: ${s.error ?? 'unknown error'}` });
        return id;
      } catch (e) {
        toast({ text: (e as Error).message });
      } finally {
        setBusy(false);
        waiting.current = null;
      }
    },
    [toast],
  );
  return { start, busy, progress };
}
