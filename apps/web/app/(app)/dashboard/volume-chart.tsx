'use client';
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis } from 'recharts';

export function VolumeChart({ data }: { data: { day: string; n: number }[] }) {
  return (
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={data} margin={{ top: 4, right: 4, bottom: 0, left: 4 }} accessibilityLayer>
        <XAxis dataKey="day" tickFormatter={(d: string) => d.slice(8)} tick={{ fontSize: 11, fill: 'var(--text-3)' }} axisLine={false} tickLine={false} interval={4} />
        <Tooltip
          cursor={{ fill: 'var(--surface-2)' }}
          contentStyle={{ background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: 8, fontSize: 12 }}
          labelStyle={{ color: 'var(--text-2)' }}
          formatter={(v) => [v, 'captures']}
        />
        <Bar dataKey="n" fill="var(--text-3)" radius={[2, 2, 0, 0]} />
      </BarChart>
    </ResponsiveContainer>
  );
}
