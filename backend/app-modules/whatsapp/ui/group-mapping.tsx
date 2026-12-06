'use client';
import * as React from 'react';
import { RefreshCw } from 'lucide-react';
import { Button, Card, EmptyState, Select, Switch, useToast } from '@ledgerlens/ui';
import type { GroupMapping } from '../server/groups';
import { api } from '../../shared/ui/fetch';

type Row = { groupId: string; client: string | null; captureEnabled: boolean };

/** §14.4 Map groups → clients. Default "auto-create one client per group" (each group = own ledger). */
export function GroupMappingTable({ data, canManage, onSaved, saveLabel = 'Save mapping' }: { data: GroupMapping; canManage: boolean; onSaved?: () => void; saveLabel?: string }) {
  const toast = useToast();
  const [d, setD] = React.useState(data);
  const [auto, setAuto] = React.useState(true);
  const [busy, setBusy] = React.useState(false);
  const initRows = React.useCallback(
    (g: GroupMapping, autoCreate: boolean): Record<string, Row> =>
      Object.fromEntries(g.groups.map((x) => [x.id, { groupId: x.id, client: x.clientId ?? (autoCreate ? 'new' : null), captureEnabled: x.clientId ? x.captureEnabled : autoCreate }])),
    [],
  );
  const [rows, setRows] = React.useState(() => initRows(data, true));

  const set = (id: string, patch: Partial<Row>) => setRows((r) => ({ ...r, [id]: { ...r[id]!, ...patch } }));

  async function refresh() {
    if (!d.connectionId) return;
    setBusy(true);
    try {
      const r = await api<{ total: number; created: number; remapped: number }>(`/api/wa/connections/${d.connectionId}/sync`, { json: {} });
      const fresh = await api<GroupMapping>('/api/groups');
      setD(fresh);
      setRows(initRows(fresh, auto));
      toast({ text: `${r.total} groups found${r.remapped ? ` · ${r.remapped} re-mapped from the previous number` : ''}` });
    } catch (e) {
      toast({ text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    setBusy(true);
    try {
      const r = await api<{ saved: number; clientsCreated: number }>('/api/groups/mapping', { json: { autoCreate: auto, rows: Object.values(rows) } });
      toast({ text: `Mapping saved${r.clientsCreated ? ` · ${r.clientsCreated} clients created` : ''}` });
      setD(await api<GroupMapping>('/api/groups'));
      onSaved?.();
    } catch (e) {
      toast({ text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  if (!d.groups.length)
    return (
      <Card>
        <EmptyState
          title="No groups yet"
          body="Add the linked WhatsApp number to each client's bookkeeping group, then refresh. Groups appear here automatically."
          action={d.connectionId ? <Button onClick={refresh} loading={busy}><RefreshCw size={16} strokeWidth={1.5} /> Refresh groups</Button> : <a className="underline" href="/settings/whatsapp">Connect WhatsApp first</a>}
        />
      </Card>
    );

  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3">
        <span className="text-[15px] font-semibold"><span className="num">{d.groups.length}</span> groups found</span>
        {d.connectionId ? (
          <Button size="sm" variant="secondary" onClick={refresh} loading={busy}>
            <RefreshCw size={14} strokeWidth={1.5} /> Refresh
          </Button>
        ) : null}
      </div>
      <div className="border-b border-line px-4 py-3">
        <Switch
          id="auto-create"
          checked={auto}
          onCheckedChange={(v) => {
            setAuto(v);
            setRows((r) => Object.fromEntries(Object.entries(r).map(([k, x]) => [k, { ...x, client: x.client === 'new' && !v ? null : !x.client && v ? 'new' : x.client, captureEnabled: v ? true : x.captureEnabled }])));
          }}
          label="Auto-create one client per group (each group = own ledger)"
        />
      </div>
      <div className="hidden grid-cols-[1fr_260px_100px] gap-3 border-b border-line px-4 py-2 sm:grid">
        <span className="micro">Group</span>
        <span className="micro">Client</span>
        <span className="micro">Capture</span>
      </div>
      <ul className="divide-y divide-line">
        {d.groups.map((g) => {
          const r = rows[g.id]!;
          return (
            <li key={g.id} className="grid gap-2 px-4 py-3 sm:grid-cols-[1fr_260px_100px] sm:items-center sm:gap-3">
              <div className="min-w-0">
                <div className="truncate font-medium">{g.name}</div>
                {!g.botIsAdmin ? <div className="text-[12px] text-text-3">Make this number a group admin to include an &quot;Open in WhatsApp&quot; link in exports.</div> : null}
              </div>
              <Select aria-label={`Client for ${g.name}`} disabled={!canManage} value={r.client ?? ''} onChange={(e) => set(g.id, { client: e.target.value || null, captureEnabled: e.target.value ? r.captureEnabled || true : false })}>
                <option value="">— Not a client —</option>
                <option value="new">+ Create client “{g.name.slice(0, 30)}”</option>
                {d.clients.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
              <Switch label={r.captureEnabled ? 'On' : 'Off'} id={`cap-${g.id}`} disabled={!canManage || !r.client} checked={r.captureEnabled && !!r.client} onCheckedChange={(v) => set(g.id, { captureEnabled: v })} />
            </li>
          );
        })}
      </ul>
      {canManage ? (
        <div className="flex justify-end border-t border-line px-4 py-3">
          <Button variant="accent" onClick={save} loading={busy}>
            {saveLabel}
          </Button>
        </div>
      ) : null}
    </Card>
  );
}
