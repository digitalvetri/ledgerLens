'use client';
import { Area, AreaChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

export function GrowthChart({ data }: { data: { day: string; users: number; organizations: number }[] }) {
  return (
    <ResponsiveContainer width="100%" height="100%">
      <AreaChart data={data} margin={{ top: 4, right: 8, bottom: 0, left: -20 }} accessibilityLayer>
        <defs>
          <linearGradient id="gUsers" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#1F4FD1" stopOpacity={0.35} /><stop offset="100%" stopColor="#1F4FD1" stopOpacity={0} /></linearGradient>
          <linearGradient id="gOrgs" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#B8862B" stopOpacity={0.3} /><stop offset="100%" stopColor="#B8862B" stopOpacity={0} /></linearGradient>
        </defs>
        <CartesianGrid stroke="var(--line)" vertical={false} />
        <XAxis dataKey="day" tickFormatter={(d: string) => d.slice(8)} tick={{ fontSize: 11, fill: 'var(--text-3)' }} axisLine={false} tickLine={false} interval={4} />
        <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: 'var(--text-3)' }} axisLine={false} tickLine={false} />
        <Tooltip contentStyle={{ background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: 10, fontSize: 12 }} labelStyle={{ color: 'var(--text-2)' }} />
        <Legend iconType="circle" wrapperStyle={{ fontSize: 12 }} />
        <Area type="monotone" dataKey="users" name="Logins" stroke="#1F4FD1" strokeWidth={2} fill="url(#gUsers)" />
        <Area type="monotone" dataKey="organizations" name="Organizations" stroke="#B8862B" strokeWidth={2} fill="url(#gOrgs)" />
      </AreaChart>
    </ResponsiveContainer>
  );
}
