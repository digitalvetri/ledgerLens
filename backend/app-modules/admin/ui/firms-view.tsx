'use client';
import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Plus } from 'lucide-react';
import { Badge, Button, Card, Dialog, Field, Input, useToast } from '@ledgerlens/ui';
import { istDate } from '../../shared/ui/format';
import { api } from '../../shared/ui/fetch';
import { NewUserLogin } from './new-user-login';
import { UserAiKey } from './user-ai-key';

export type FirmRow = { firm_id: string; name: string; slug: string; status: string; has_ai_key: boolean; captures_processed: number; ai_cost_micro_usd: number | string; wa_connected: number; wa_total: number; members: number; created_at: string; kind?: string };

export function FirmsView({ rows, userKeyHint }: { rows: FirmRow[]; userKeyHint: string | null }) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = React.useState(false);
  const [q, setQ] = React.useState('');
  const [err, setErr] = React.useState<string | null>(null);
  const found = rows.filter((r) => !q || `${r.name} ${r.slug}`.toLowerCase().includes(q.toLowerCase()));
  const [limit, setLimit] = React.useState(100);
  const shown = found.slice(0, limit);
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 pb-5">
        <h1 className="mr-2 text-[28px] font-semibold leading-[1.2] tracking-tight">Organizations <span className="num text-[15px] font-normal text-text-3">({rows.length})</span></h1>
        <Input aria-label="Search firms" placeholder="Search firms" className="h-9 w-64 text-sm" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="ml-auto flex gap-2"><UserAiKey hint={userKeyHint} /><NewUserLogin /><Button variant="primary" onClick={() => setOpen(true)}><Plus size={16} /> New organization</Button></div>
      </div>
      <Card className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-line bg-surface-2 text-left">
              {['Firm', 'Licence', 'AI key', 'Members', 'WhatsApp', 'Read this month', 'AI cost', 'Created'].map((h) => <th key={h} className="micro px-4 py-2.5 font-medium">{h}</th>)}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {shown.map((f) => (
              <tr key={f.firm_id} className="hover:bg-surface-2">
                <td className="px-4 py-3"><Link className="font-medium hover:underline" href={`/admin/firms/${f.firm_id}`}>{f.name}</Link>{f.kind === 'user' ? <Badge className="ml-2" tone="neutral">User</Badge> : null}<div className="num text-[12px] text-text-3">{f.slug}</div></td>
                <td className="px-4 py-3"><Badge tone={f.status === 'active' ? 'ok' : 'bad'}>{f.status}</Badge></td>
                <td className="px-4 py-3">{f.has_ai_key ? <Badge tone="ok">saved</Badge> : <Badge tone="warn">missing</Badge>}</td>
                <td className="num px-4 py-3">{f.members}</td>
                <td className="num px-4 py-3">{f.wa_connected}/{f.wa_total}</td>
                <td className="num px-4 py-3">{f.captures_processed}</td>
                <td className="num px-4 py-3">${(Number(f.ai_cost_micro_usd) / 1e6).toFixed(2)}</td>
                <td className="num px-4 py-3 text-text-2">{istDate(f.created_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      {found.length > limit ? (
        <div className="mt-3 flex items-center gap-3 text-[13px] text-text-3">
          Showing {limit} of {found.length}. Search to find the others.
          <Button size="sm" variant="secondary" onClick={() => setLimit((n) => n + 100)}>Show 100 more</Button>
        </div>
      ) : null}
      <Dialog open={open} onOpenChange={setOpen} title="New organization" description="The owner must already have an account (All logins → New user).">
        <form
          className="flex flex-col gap-4"
          onSubmit={async (e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            setErr(null);
            try {
              const r = await api<{ id: string }>('/api/admin/firms', { json: { name: f.get('name'), ownerEmail: f.get('owner'), gstin: f.get('gstin') } });
              toast({ text: 'Firm created' });
              router.push(`/admin/firms/${r.id}`);
            } catch (x) {
              setErr((x as Error).message);
            }
          }}
        >
          <Field label="Firm name" htmlFor="nf-name"><Input id="nf-name" name="name" required minLength={2} autoFocus /></Field>
          <Field label="Owner email" htmlFor="nf-owner"><Input id="nf-owner" name="owner" type="email" required /></Field>
          <Field label="GSTIN (optional)" htmlFor="nf-gstin"><Input id="nf-gstin" name="gstin" className="uppercase" maxLength={15} /></Field>
          {err ? <p role="alert" className="text-sm text-bad">{err}</p> : null}
          <div className="flex justify-end"><Button type="submit" variant="primary">Create firm</Button></div>
        </form>
      </Dialog>
    </>
  );
}
