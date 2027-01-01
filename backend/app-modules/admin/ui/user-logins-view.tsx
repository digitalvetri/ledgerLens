'use client';
import * as React from 'react';
import Link from 'next/link';
import { Download, Search } from 'lucide-react';
import { Badge, Card, EmptyState, Input, Select } from '@ledgerlens/ui';
import { ago, istDate } from '../../shared/ui/format';
import { KANAKKU_LABEL, KANAKKU_TONE, STATE_LABEL, STATE_TONE, usd, usedWithin, type UserLoginRow } from '../user-login-rows';
import { NewUserLogin } from './new-user-login';

const SORTS: Record<string, [string, (a: UserLoginRow, b: UserLoginRow) => number]> = {
  joined: ['Newest first', (a, b) => b.createdAt.localeCompare(a.createdAt)],
  active: ['Last active', (a, b) => (b.lastActive ?? '').localeCompare(a.lastActive ?? '')],
  sent: ['Most sent this month', (a, b) => b.sentMonth - a.sentMonth],
  cost: ['Highest AI cost this month', (a, b) => b.aiCostUsd - a.aiCostUsd],
};
const FILTERS: Record<string, [string, (r: UserLoginRow) => boolean]> = {
  all: ['All accounts', () => true],
  used: ['Used in last 7 days', (r) => usedWithin(r, 7)],
  idle: ['Not used in 30 days', (r) => !usedWithin(r, 30)],
  kanakku: ['Kanakku connected', (r) => r.kanakku !== 'none'],
  blocked: ['Blocked', (r) => r.state === 'blocked'],
};
const SHOWN = 300;

export function UserLoginsView({ rows }: { rows: UserLoginRow[] }) {
  const [q, setQ] = React.useState('');
  const [filter, setFilter] = React.useState('all');
  const [sort, setSort] = React.useState('joined');
  const find = q.trim().toLowerCase();
  const list = rows.filter((r) => FILTERS[filter]![1](r) && (!find || `${r.business} ${r.name} ${r.email}`.toLowerCase().includes(find))).sort(SORTS[sort]![1]);
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 pb-5">
        <h1 className="mr-2 text-[28px] font-semibold leading-[1.2] tracking-tight">User accounts <span className="num text-[15px] font-normal text-text-3">({list.length})</span></h1>
        <div className="relative">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-3" aria-hidden />
          <Input aria-label="Search user accounts" placeholder="Search business, name or email" className="h-9 w-64 pl-8 text-sm" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <Select aria-label="Filter" className="h-9 w-48 text-sm" value={filter} onChange={(e) => setFilter(e.target.value)}>{Object.entries(FILTERS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</Select>
        <Select aria-label="Sort" className="h-9 w-56 text-sm" value={sort} onChange={(e) => setSort(e.target.value)}>{Object.entries(SORTS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</Select>
        <div className="ml-auto flex items-center gap-2">
          <a href="/api/admin/user-logins" download className="inline-flex h-9 items-center gap-2 rounded-[8px] border border-line bg-surface px-3 text-[13px] font-medium text-text-2 hover:bg-surface-2"><Download size={16} aria-hidden /> Download Excel</a>
          <NewUserLogin />
        </div>
      </div>
      <Card className="overflow-x-auto">{list.length ? <UserLoginTable rows={list.slice(0, SHOWN)} /> : <EmptyState title="No accounts found" body="Try a different search or filter." />}</Card>
      {list.length > SHOWN ? <p className="mt-3 text-[13px] text-text-3">Showing the first {SHOWN}. Search to find the others, or download the Excel file for all of them.</p> : null}
    </>
  );
}

export function UserLoginTable({ rows }: { rows: UserLoginRow[] }) {
  return (
    <table className="w-full text-sm">
      <thead>
        <tr className="border-b border-line bg-surface-2 text-left">
          {['Account', 'Status', 'Joined', 'Last active', 'Sent (month)', 'Vouchers', 'Not read', 'AI cost (month)', 'Kanakku'].map((h) => <th key={h} className="micro whitespace-nowrap px-3 py-2.5 font-medium">{h}</th>)}
        </tr>
      </thead>
      <tbody className="divide-y divide-line">
        {rows.map((r) => (
          <tr key={r.firmId} className="hover:bg-surface-2">
            <td className="max-w-60 px-3 py-3">
              <Link className="block truncate font-medium hover:underline" href={`/admin/user-logins/users/${r.firmId}`}>{r.business}</Link>
              <div className="truncate text-[13px] text-text-3">{r.name} · {r.email}</div>
            </td>
            <td className="whitespace-nowrap px-3 py-3"><Badge tone={STATE_TONE[r.state]}>{STATE_LABEL[r.state]}</Badge></td>
            <td className="num whitespace-nowrap px-3 py-3 text-text-2">{istDate(r.createdAt)}</td>
            <td className="whitespace-nowrap px-3 py-3 text-text-2" suppressHydrationWarning>{r.lastActive ? ago(r.lastActive) : 'Never'}</td>
            <td className="num px-3 py-3">{r.sentMonth}</td>
            <td className="num px-3 py-3">{r.vouchers}</td>
            <td className="num px-3 py-3">{r.failed ? <span className="text-bad">{r.failed}</span> : 0}</td>
            <td className="num px-3 py-3">{usd(r.aiCostUsd)}</td>
            <td className="whitespace-nowrap px-3 py-3"><Badge tone={KANAKKU_TONE[r.kanakku]}>{KANAKKU_LABEL[r.kanakku]}</Badge></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
