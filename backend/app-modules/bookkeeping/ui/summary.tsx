'use client';
import * as React from 'react';
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Card, CardHeader, EmptyState, Stat, cn } from '@ledgerlens/ui';
import { inr } from '../../shared/ui/format';
import { byAccount, byTime, ownMoney, totals, type BookAccount, type BookEntry } from '@ledgerlens/core/books-model';

const IN = 'var(--ok)';
const OUT = 'var(--gold)';
const compact = (paise: number) => {
  const r = paise / 100;
  if (Math.abs(r) >= 1e7) return `₹${(r / 1e7).toFixed(1)}Cr`;
  if (Math.abs(r) >= 1e5) return `₹${(r / 1e5).toFixed(1)}L`;
  if (Math.abs(r) >= 1e3) return `₹${(r / 1e3).toFixed(0)}k`;
  return `₹${r.toFixed(0)}`;
};
const tooltip = {
  contentStyle: { background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: 8, fontSize: 12, color: 'var(--text)' },
  labelStyle: { color: 'var(--text-2)' },
  formatter: (v: unknown, name: unknown) => [inr(Number(v)), name === 'inPaise' ? 'Money in' : 'Money out'] as [string, string],
};
const legend = (v: string) => <span className="text-[12px] text-text-2">{v === 'inPaise' ? 'Money in' : 'Money out'}</span>;
const axis = { fontSize: 11, fill: 'var(--text-3)' };

/** Summary: totals, by account (bar) and by week or month (line). No categories. */
export function BooksSummary({ entries: all, accounts, period, onOpenAccount }: { entries: BookEntry[]; accounts: BookAccount[]; period: { from: string; to: string }; onOpenAccount: (id: string | null) => void }) {
  // Bank <-> Cash transfers only move the client's own money between accounts: they are left out of money in / out.
  const entries = React.useMemo(() => ownMoney(all), [all]);
  const t = totals(entries);
  const acc = React.useMemo(() => byAccount(entries, accounts), [entries, accounts]);
  const time = React.useMemo(() => byTime(entries, period.from, period.to), [entries, period.from, period.to]);
  const pick = (d: unknown) => {
    const k = (d as { payload?: { key?: string } }).payload?.key;
    onOpenAccount(!k || k === 'none' ? null : k);
  };

  if (!entries.length)
    return (
      <Card>
        <EmptyState title="Nothing to sum up yet" body="There are no entries in this period. Pick a longer period with the period picker, or add an entry." />
      </Card>
    );

  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Money in" value={<span className="text-[20px] text-ok sm:text-[24px]">{inr(t.inPaise)}</span>} sub={`${entries.filter((e) => e.direction === 'in').length} entries`} />
        <Stat label="Money out" value={<span className="text-[20px] sm:text-[24px]">{inr(t.outPaise)}</span>} sub={`${entries.filter((e) => e.direction === 'out').length} entries`} />
        <Stat label="Money in minus money out" value={<span className={cn('text-[20px] sm:text-[24px]', t.netPaise < 0 && 'text-bad')}>{inr(t.netPaise)}</span>} sub="For this period" />
        <Stat label="Paid via not known" value={<span className="text-[20px] sm:text-[24px]">{entries.filter((e) => !e.bookAccountId).length}</span>} sub="Entries to sort out" />
      </div>

      <div className="grid gap-3 xl:grid-cols-2">
        <Card>
          <CardHeader title="By account" />
          <div className="h-64 px-2 pb-3" role="img" aria-label="Money in and money out by account">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={acc} margin={{ top: 8, right: 8, bottom: 0, left: 8 }} accessibilityLayer>
                <CartesianGrid vertical={false} stroke="var(--line)" />
                <XAxis dataKey="label" tick={axis} axisLine={false} tickLine={false} interval={0} tickFormatter={(s: string) => (s.length > 14 ? `${s.slice(0, 13)}…` : s)} />
                <YAxis tick={axis} axisLine={false} tickLine={false} tickFormatter={compact} width={56} />
                <Tooltip cursor={{ fill: 'var(--surface-2)' }} {...tooltip} />
                <Legend formatter={legend} />
                <Bar dataKey="inPaise" fill={IN} radius={[3, 3, 0, 0]} maxBarSize={36} cursor="pointer" onClick={pick} />
                <Bar dataKey="outPaise" fill={OUT} radius={[3, 3, 0, 0]} maxBarSize={36} cursor="pointer" onClick={pick} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <ul className="divide-y divide-line border-t border-line">
            {acc.map((r) => (
              <li key={r.key}>
                <button type="button" onClick={() => onOpenAccount(r.key === 'none' ? null : r.key)} className="grid min-h-11 w-full grid-cols-[1fr_auto_auto] items-center gap-3 px-4 py-2 text-left text-[13px] hover:bg-surface-2">
                  <span className="truncate">{r.label} <span className="text-text-3">· {r.count}</span></span>
                  <span className="num text-ok">{inr(r.inPaise)}</span>
                  <span className="num">{inr(r.outPaise)}</span>
                </button>
              </li>
            ))}
          </ul>
        </Card>

        <Card>
          <CardHeader title={time.unit === 'week' ? 'By week' : 'By month'} />
          <div className="h-64 px-2 pb-3" role="img" aria-label={`Money in and money out by ${time.unit}`}>
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={time.rows} margin={{ top: 8, right: 12, bottom: 0, left: 8 }} accessibilityLayer>
                <CartesianGrid vertical={false} stroke="var(--line)" />
                <XAxis dataKey="label" tick={axis} axisLine={false} tickLine={false} minTickGap={12} />
                <YAxis tick={axis} axisLine={false} tickLine={false} tickFormatter={compact} width={56} />
                <Tooltip {...tooltip} />
                <Legend formatter={legend} />
                <Line type="monotone" dataKey="inPaise" stroke={IN} strokeWidth={2} dot={{ r: 2 }} />
                <Line type="monotone" dataKey="outPaise" stroke={OUT} strokeWidth={2} dot={{ r: 2 }} />
              </LineChart>
            </ResponsiveContainer>
          </div>
          <ul className="max-h-60 divide-y divide-line overflow-y-auto border-t border-line">
            {time.rows.map((r) => (
              <li key={r.key} className="grid min-h-10 grid-cols-[1fr_auto_auto] items-center gap-3 px-4 py-2 text-[13px]">
                <span>{time.unit === 'week' ? `Week of ${r.label}` : r.label}</span>
                <span className="num text-ok">{inr(r.inPaise)}</span>
                <span className="num">{inr(r.outPaise)}</span>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </div>
  );
}
