'use client';
import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Button, Card, CardHeader, Input, Switch } from '@ledgerlens/ui';
import { api } from '../../shared/ui/fetch';

export function AdminControls({ flags }: { flags: { key: string; enabled: boolean; description: string | null }[] }) {
  const router = useRouter();
  const [newFlag, setNewFlag] = React.useState('');
  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader title="Feature flags" />
        <ul className="divide-y divide-line">
          {flags.map((f) => (
            <li key={f.key} className="flex items-center justify-between px-3 py-2 text-sm">
              <span className="num">{f.key}</span>
              <Switch id={`flag-${f.key}`} checked={f.enabled} onCheckedChange={async (v) => { await api('/api/admin/flags', { json: { key: f.key, enabled: v } }); router.refresh(); }} />
            </li>
          ))}
        </ul>
        <form className="flex gap-2 p-3" onSubmit={async (e) => { e.preventDefault(); await api('/api/admin/flags', { json: { key: newFlag, enabled: false } }); setNewFlag(''); router.refresh(); }}>
          <Input aria-label="New flag key" placeholder="new_flag_key" value={newFlag} onChange={(e) => setNewFlag(e.target.value)} className="h-9 text-sm" />
          <Button size="sm" type="submit" variant="secondary">Add</Button>
        </form>
      </Card>
    </div>
  );
}
