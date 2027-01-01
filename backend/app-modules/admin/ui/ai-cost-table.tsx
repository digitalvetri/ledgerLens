'use client';
import * as React from 'react';
import Link from 'next/link';
import { Card, Select } from '@ledgerlens/ui';
import { aiCost, type AiCostLine, type AiCostMonth } from '../ai-cost-rows';
import { usd } from '../user-login-rows';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthName = (p: string) => `${MONTHS[Number(p.slice(5)) - 1]} ${p.slice(0, 4)}`;
const SHOWN = 300;

/** What the AI cost: each account, all Users, all Companies and the total. */
export function AiCostTable({ rows, thisMonth }: { rows: AiCostMonth[]; thisMonth: string }) {
  const [month, setMonth] = React.useState('');
  const c = aiCost(rows, month);
  const months = [...new Set([thisMonth, ...rows.flatMap((r) => (r.period ? [r.period] : []))])].sort().reverse();
  const heads = ['Account', 'Files read', 'AI cost'];
  const line = (l: AiCostLine, href: string | null, cls = '') => (
    <tr key={l.firmId || l.name} className={cls}>
      <td className={`max-w-60 truncate py-2.5 pr-3 ${href ? 'pl-6' : 'pl-3'}`}>{href ? <Link className="hover:underline" href={href}>{l.name}</Link> : l.name}</td>
      <td className="num px-3 py-2.5 text-right">{l.files}</td>
      <td className="num px-3 py-2.5 text-right font-semibold">{usd(l.total)}</td>
    </tr>
  );
  const group = 'bg-surface-2 font-semibold';
  return (
    <section id="ai-cost" className="mt-8 scroll-mt-20">
      <div className="flex flex-wrap items-center gap-3 pb-3">
        <h2 className="text-[20px] font-semibold tracking-tight">AI cost</h2>
        <Select aria-label="Month" className="h-9 w-44 text-sm" value={month} onChange={(e) => setMonth(e.target.value)}>
          <option value="">All months</option>
          {months.map((p) => <option key={p} value={p}>{monthName(p)}</option>)}
        </Select>
      </div>
      <Card className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead><tr className="border-b border-line text-left">{heads.map((h, i) => <th key={h} className={`micro whitespace-nowrap px-3 py-2.5 font-medium ${i ? 'text-right' : ''}`}>{h}</th>)}</tr></thead>
          <tbody className="divide-y divide-line">
            {line(c.allUsers, null, group)}
            {c.users.slice(0, SHOWN).map((l) => line(l, `/admin/user-logins/users/${l.firmId}`))}
            {line(c.allCompanies, null, group)}
            {c.companies.slice(0, SHOWN).map((l) => line(l, `/admin/firms/${l.firmId}`))}
            {line(c.all, null, 'border-t-2 border-line-strong bg-surface-2 text-[15px] font-semibold')}
          </tbody>
        </table>
      </Card>
      <p className="mt-2 text-[12px] text-text-3">Cost of reading files with AI, in US dollars (an estimate). Files fetched from Kanakku are included.</p>
    </section>
  );
}
