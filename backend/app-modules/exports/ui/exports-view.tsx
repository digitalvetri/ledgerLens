'use client';
import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Download, FileDown } from 'lucide-react';
import { Amount, Badge, Button, Card, Dialog, EmptyState, Field, Input, MobileCardList, Select, Switch, TabPanel, Tabs, useToast } from '@ledgerlens/ui';
import type { GroupActivity } from '@ledgerlens/server/export-data';
import { PeriodSelect } from '../../shared/ui/period-select';
import { useExport } from '../../shared/ui/use-export';
import { istDateTime } from '../../shared/ui/format';
import { periodLabel } from '../../shared/server/period';
import { api } from '../../shared/ui/fetch';

type Hist = { id: string; scope: string; kind: string; status: string; fileName: string | null; fileCount: number; period: string; createdAt: string; by: string };
type Sched = { id: string; frequency: string; dayOfMonth: number | null; weekday: number | null; emailTo: string[]; lastRunAt: string | null };
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function ExportsView(p: { period: string; current: string; canExport: boolean; groups: GroupActivity[]; history: Hist[]; schedules: Sched[] }) {
  const router = useRouter();
  const toast = useToast();
  const [tab, setTab] = React.useState('groups');
  const [confirm, setConfirm] = React.useState<{ group?: GroupActivity; all?: boolean; review: number } | null>(null);
  const [thumbs, setThumbs] = React.useState(false);
  const { start, busy, progress } = useExport();
  const active = p.groups.filter((g) => g.activity > 0);
  const skipped = p.groups.length - active.length;
  const reviewTotal = active.reduce((n, g) => n + g.needsReview, 0);

  const go = async (c: { group?: GroupActivity; all?: boolean }) => {
    setConfirm(null);
    await (c.all ? start({ scope: 'all_groups', kind: 'zip', period: p.period, embedThumbnails: thumbs }) : start({ scope: 'group', kind: 'xlsx', period: p.period, groupId: c.group!.groupId, embedThumbnails: thumbs }));
    router.refresh();
  };
  const request = (c: { group?: GroupActivity; all?: boolean }) => {
    const review = c.all ? reviewTotal : c.group!.needsReview;
    if (review > 0) setConfirm({ ...c, review });
    else void go(c);
  };

  return (
    <>
      <div className="flex flex-wrap items-center gap-2 pb-2">
        <h1 className="mr-2 text-[28px] font-semibold leading-[1.2] tracking-tight">Exports</h1>
        <PeriodSelect value={p.period} current={p.current} />
        {p.canExport ? (
          <Button className="ml-auto max-sm:hidden" variant="accent" disabled={!active.length} loading={busy} onClick={() => request({ all: true })}>
            <Download size={16} strokeWidth={1.5} /> Download all groups
          </Button>
        ) : null}
      </div>
      <p className="pb-4 text-[13px] text-text-3">
        {active.length} groups with activity · {skipped} skipped (no captures in {periodLabel(p.period)})
        <span className="ml-4 inline-flex items-center gap-2 align-middle">
          <Switch id="thumbs" checked={thumbs} onCheckedChange={setThumbs} label="Embed thumbnails (+15–30 KB per row)" />
        </span>
      </p>
      {busy && progress ? (
        <Card className="mb-4 p-4" aria-live="polite">
          <div className="mb-2 text-sm">{progress.total > 1 ? `Building ${progress.done} of ${progress.total} groups…` : 'Building…'}</div>
          <div className="h-2 overflow-hidden rounded-full bg-surface-2">
            <div className="h-full bg-gold transition-[width] duration-300" style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 10}%` }} />
          </div>
        </Card>
      ) : null}
      <Tabs value={tab} onValueChange={setTab} tabs={[{ value: 'groups', label: 'By group' }, { value: 'history', label: 'History' }, { value: 'schedules', label: 'Schedules' }]}>
        <TabPanel value="groups" className="pt-4">
          {!p.groups.length ? (
            <Card><EmptyState title="No groups mapped" body="Map WhatsApp groups to clients — each group gets its own Excel file." /></Card>
          ) : (
            <>
              <Card className="hidden overflow-x-auto sm:block">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-line bg-surface-2 text-left">
                      <th className="micro px-4 py-2.5 font-medium">Group</th>
                      <th className="micro px-4 py-2.5 text-right font-medium">Rows</th>
                      <th className="micro px-4 py-2.5 text-right font-medium">Total in</th>
                      <th className="micro px-4 py-2.5 text-right font-medium">Total out</th>
                      <th className="micro px-4 py-2.5 text-right font-medium">Review</th>
                      <th className="px-4 py-2.5"><span className="sr-only">Download</span></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {p.groups.map((g) => (
                      <tr key={g.groupId} className={g.activity ? '' : 'text-text-3'}>
                        <td className="px-4 py-3"><span className="font-medium">{g.groupName}</span>{g.clientName && g.clientName !== g.groupName ? <span className="ml-2 text-[12px] text-text-3">{g.clientName}</span> : null}</td>
                        <td className="num px-4 py-3 text-right">{g.rows}</td>
                        <td className="px-4 py-3 text-right"><Amount paise={g.totalInPaise} /></td>
                        <td className="px-4 py-3 text-right"><Amount paise={g.totalOutPaise} /></td>
                        <td className={`num px-4 py-3 text-right ${g.needsReview ? 'text-warn' : ''}`}>{g.needsReview}{g.needsReview ? ' !' : ''}</td>
                        <td className="px-4 py-3 text-right">
                          {g.activity && p.canExport ? (
                            <Button variant="secondary" aria-label={`Download Excel for ${g.groupName}`} onClick={() => request({ group: g })} disabled={busy}>
                              <FileDown size={20} strokeWidth={1.75} aria-hidden /> Download Excel
                            </Button>
                          ) : <span className="text-sm">{g.activity ? '' : 'No entries'}</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Card>
              <div className="sm:hidden">
                <MobileCardList
                  items={p.groups}
                  keyOf={(g) => g.groupId}
                  onSelect={(g) => g.activity && p.canExport && request({ group: g })}
                  render={(g) => (
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="truncate font-medium">{g.groupName}</div>
                        <div className="num text-[12px] text-text-3">{g.rows} rows · in <Amount paise={g.totalInPaise} />{g.needsReview ? ` · ${g.needsReview} review` : ''}</div>
                      </div>
                      {g.activity ? <FileDown size={24} strokeWidth={1.75} role="img" aria-label="Download Excel" /> : <span className="text-sm text-text-3">No entries</span>}
                    </div>
                  )}
                />
                {p.canExport ? (
                  <div className="fixed inset-x-0 bottom-14 z-20 border-t border-line bg-bg/95 p-3 backdrop-blur">
                    <Button className="w-full" variant="accent" disabled={!active.length} loading={busy} onClick={() => request({ all: true })}>Download all groups</Button>
                  </div>
                ) : null}
              </div>
            </>
          )}
        </TabPanel>
        <TabPanel value="history" className="pt-4">
          <Card>
            {p.history.length ? (
              <ul className="divide-y divide-line">
                {p.history.map((h) => (
                  <li key={h.id} className="grid gap-1 px-4 py-3 text-sm sm:grid-cols-[1fr_120px_160px_140px_100px] sm:items-center">
                    <span className="num truncate">{h.fileName ?? `${h.scope} · ${h.kind}`}</span>
                    <span className="text-text-2">{periodLabel(new Date(new Date(h.period).getTime() + 330 * 60_000).toISOString().slice(0, 7))}</span>
                    <span className="num text-text-3">{istDateTime(h.createdAt)}</span>
                    <span className="truncate text-text-2">{h.by}</span>
                    {h.status === 'ready' ? <a className="underline sm:text-right" href={`/api/exports/${h.id}/download`}>Download</a> : <Badge tone={h.status === 'failed' ? 'bad' : 'neutral'}>{h.status}</Badge>}
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState title="No exports yet" body="Every export is kept as its own file, so earlier downloads stay valid for audit." />
            )}
          </Card>
        </TabPanel>
        <TabPanel value="schedules" className="pt-4">
          <Schedules schedules={p.schedules} canExport={p.canExport} onChange={() => router.refresh()} toast={toast} />
        </TabPanel>
      </Tabs>
      <Dialog
        open={!!confirm}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={`${confirm?.review ?? 0} rows still need review`}
        description="Export anyway (they go to the Exceptions sheet) or review first?"
        footer={
          <>
            <Button variant="secondary" onClick={() => router.push('/review')}>Review first</Button>
            <Button variant="primary" onClick={() => confirm && go(confirm)}>Export anyway</Button>
          </>
        }
      />
    </>
  );
}

function Schedules({ schedules, canExport, onChange, toast }: { schedules: Sched[]; canExport: boolean; onChange: () => void; toast: ReturnType<typeof useToast> }) {
  const [freq, setFreq] = React.useState('monthly');
  async function create(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    try {
      await api('/api/exports/schedules', {
        json: {
          frequency: freq,
          dayOfMonth: Number(f.get('day') ?? 1),
          weekday: Number(f.get('weekday') ?? 1),
          emailTo: String(f.get('emails')).split(/[,\s]+/).filter(Boolean),
        },
      });
      onChange();
      toast({ text: 'Schedule created' });
    } catch (err) {
      toast({ text: (err as Error).message });
    }
  }
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        {schedules.length ? (
          <ul className="divide-y divide-line">
            {schedules.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center gap-2 px-4 py-3 text-sm">
                <span className="font-medium">
                  {s.frequency === 'monthly' ? `Every month on the ${s.dayOfMonth ?? 1}${['st', 'nd', 'rd'][((s.dayOfMonth ?? 1) % 10) - 1] ?? 'th'}` : s.frequency === 'weekly' ? `Every ${WEEKDAYS[s.weekday ?? 1]}` : 'Every day'} → all groups
                </span>
                <span className="text-text-3">→ {s.emailTo.join(', ')}</span>
                {canExport ? (
                  <span className="ml-auto flex gap-1">
                    <Button size="sm" variant="ghost" onClick={async () => { await api(`/api/exports/schedules/${s.id}`, { method: 'POST' }); toast({ text: 'Running now — the email goes out when the ZIP is ready' }); }}>Run now</Button>
                    <Button size="sm" variant="ghost" onClick={async () => { await api(`/api/exports/schedules/${s.id}`, { method: 'DELETE' }); onChange(); }}>Remove</Button>
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState title="No schedules" body="e.g. on the 1st of every month, build all groups for last month and email the ZIP link." />
        )}
      </Card>
      {canExport ? (
        <Card className="p-5">
          <form onSubmit={create} className="flex flex-col gap-4">
              <h2 className="text-[18px] font-semibold">New schedule</h2>
              <Field label="Frequency" htmlFor="freq">
                <Select id="freq" value={freq} onChange={(e) => setFreq(e.target.value)}>
                  <option value="monthly">Monthly (last month)</option>
                  <option value="weekly">Weekly (last 7 days)</option>
                  <option value="daily">Daily (yesterday)</option>
                </Select>
              </Field>
              {freq === 'monthly' ? (
                <Field label="Day of month" htmlFor="day"><Input id="day" name="day" type="number" min={1} max={28} defaultValue={1} /></Field>
              ) : freq === 'weekly' ? (
                <Field label="Weekday" htmlFor="weekday">
                  <Select id="weekday" name="weekday" defaultValue="1">{WEEKDAYS.map((w, i) => <option key={w} value={i}>{w}</option>)}</Select>
                </Field>
              ) : null}
              <Field label="Email to" htmlFor="emails" hint="Comma-separated. Links require signing in.">
                <Input id="emails" name="emails" placeholder="audit@firm.in" required />
              </Field>
              <div className="flex justify-end"><Button type="submit" variant="primary">Create schedule</Button></div>
            </form>
        </Card>
      ) : null}
    </div>
  );
}
