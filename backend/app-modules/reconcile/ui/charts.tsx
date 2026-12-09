'use client';
import { Bar, BarChart, Cell, Legend, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

const tip = { background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: 8, fontSize: 12 } as const;
const pct = (v: number) => `${Math.floor(v * 100)}%`;

/** Coverage donut: share of bank transactions that have proof. */
export function CoverageDonut({ byCount, matched, missing }: { byCount: number; matched: number; missing: number }) {
  const data = matched + missing ? [{ name: 'Has proof', v: matched }, { name: 'Missing proof', v: missing }] : [{ name: 'No bank lines', v: 1 }];
  return (
    <div className="relative h-full w-full" role="img" aria-label={matched + missing ? `Coverage ${pct(byCount)}: ${matched} with proof, ${missing} missing` : 'No bank lines in this period'}>
      <ResponsiveContainer width="100%" height="100%">
        <PieChart>
          <Pie data={data} dataKey="v" innerRadius="68%" outerRadius="92%" startAngle={90} endAngle={-270} stroke="none" isAnimationActive={false}>
            {data.map((d) => <Cell key={d.name} fill={d.name === 'Has proof' ? 'var(--ok)' : d.name === 'Missing proof' ? 'var(--bad)' : 'var(--line)'} />)}
          </Pie>
          <Tooltip contentStyle={tip} />
        </PieChart>
      </ResponsiveContainer>
      <div className="pointer-events-none absolute inset-0 grid place-items-center text-center">
        <div>
          <div className="num text-2xl font-semibold">{matched + missing ? pct(byCount) : '—'}</div>
          <div className="text-[11px] text-text-3">{matched + missing ? 'covered' : 'no bank lines'}</div>
        </div>
      </div>
    </div>
  );
}

/** Per bank: transactions with proof vs missing proof (stacked). */
export function PerBankBars({ data }: { data: { bank: string; matched: number; missing: number }[] }) {
  return (
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={data} layout="vertical" margin={{ top: 4, right: 12, bottom: 0, left: 4 }} accessibilityLayer>
        <XAxis type="number" allowDecimals={false} tick={{ fontSize: 11, fill: 'var(--text-3)' }} axisLine={false} tickLine={false} />
        <YAxis type="category" dataKey="bank" width={96} tick={{ fontSize: 11, fill: 'var(--text-2)' }} axisLine={false} tickLine={false} />
        <Tooltip cursor={{ fill: 'var(--surface-2)' }} contentStyle={tip} />
        <Legend wrapperStyle={{ fontSize: 12 }} />
        <Bar dataKey="matched" name="Has proof" stackId="a" fill="var(--ok)" />
        <Bar dataKey="missing" name="Missing proof" stackId="a" fill="var(--bad)" radius={[0, 3, 3, 0]} />
      </BarChart>
    </ResponsiveContainer>
  );
}

/** Weekly coverage trend. */
export function WeeklyLine({ data }: { data: { week: string; coverage: number }[] }) {
  return (
    <ResponsiveContainer width="100%" height="100%">
      <LineChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 0 }} accessibilityLayer>
        <XAxis dataKey="week" tick={{ fontSize: 11, fill: 'var(--text-3)' }} axisLine={false} tickLine={false} />
        <YAxis domain={[0, 1]} tickFormatter={pct} width={40} tick={{ fontSize: 11, fill: 'var(--text-3)' }} axisLine={false} tickLine={false} />
        <Tooltip contentStyle={tip} formatter={(v) => [pct(Number(v)), 'Coverage']} />
        <Line dataKey="coverage" stroke="var(--gold)" strokeWidth={2} dot={{ r: 3 }} isAnimationActive={false} />
      </LineChart>
    </ResponsiveContainer>
  );
}
