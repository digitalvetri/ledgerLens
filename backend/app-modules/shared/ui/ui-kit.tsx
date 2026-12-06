'use client';
import * as React from 'react';
import { Inbox } from 'lucide-react';
import {
  Amount,
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  CommandPalette,
  ConfidenceDot,
  Dialog,
  EmptyState,
  Field,
  FieldWithConfidence,
  ImageViewer,
  Input,
  KeyboardHint,
  MobileCardList,
  QRPanel,
  Segmented,
  Select,
  Sheet,
  Skeleton,
  Stat,
  StepWizard,
  Switch,
  TabPanel,
  Tabs,
  Textarea,
  UsageMeter,
  Utr,
  useToast,
} from '@ledgerlens/ui';

const SAMPLE_IMG =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="270" height="540"><rect width="270" height="540" fill="#fff"/><rect width="270" height="36" fill="#5f259f"/><circle cx="135" cy="110" r="28" fill="#1e8e3e"/><text x="135" y="200" text-anchor="middle" font-family="Arial" font-size="30" font-weight="700">₹3,200</text><text x="135" y="232" text-anchor="middle" font-family="Arial" font-size="13" fill="#555">Paid to Kumar Yarns</text><text x="20" y="300" font-family="monospace" font-size="13">UTR 330198765432</text></svg>');

function H({ children }: { children: React.ReactNode }) {
  return <h2 className="micro mb-3 mt-8 first:mt-0">{children}</h2>;
}

export function KitBody({ theme }: { theme: 'light' | 'dark' }) {
  const toast = useToast();
  const [tab, setTab] = React.useState('a');
  const [seg, setSeg] = React.useState<'m' | 'y'>('m');
  const [sw, setSw] = React.useState(true);
  const [dlg, setDlg] = React.useState(false);
  const [sheet, setSheet] = React.useState(false);
  const [cmd, setCmd] = React.useState(false);
  const id = (s: string) => `${theme}-${s}`;
  return (
    <div className="flex flex-col">
      <H>Typography</H>
      <p className="text-[36px] font-semibold leading-[1.05] tracking-[-0.02em] sm:text-[56px]">Display 56</p>
      <p className="text-2xl font-semibold">H1 page title 24</p>
      <p className="text-lg font-semibold">H2 section 18</p>
      <p className="text-[15px]">Body 15 — UPI screenshots become a reconciled ledger.</p>
      <p className="text-[13px] font-medium text-text-2">Small / label 13</p>
      <p className="micro">Micro column header 12</p>
      <p className="mt-1 flex flex-wrap items-center gap-4">
        <Amount paise={12345650} /> <Utr value="330198765432" />
      </p>

      <H>Buttons (one gold accent per screen)</H>
      <div className="flex flex-wrap gap-2">
        <Button variant="primary">Primary</Button>
        {theme === 'light' ? <Button variant="accent">Accent (gold)</Button> : null}
        <Button variant="secondary">Secondary</Button>
        <Button variant="ghost">Ghost</Button>
        <Button variant="danger">Danger</Button>
        <Button variant="secondary" kbd="A">With key</Button>
        <Button variant="primary" loading>Loading</Button>
        <Button variant="secondary" disabled>Disabled</Button>
      </div>

      <H>Inputs</H>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Input" htmlFor={id('in')}><Input id={id('in')} placeholder="Sharma & Associates" /></Field>
        <Field label="Select" htmlFor={id('sel')}><Select id={id('sel')}><option>PhonePe</option><option>GPay</option></Select></Field>
        <Field label="With error" htmlFor={id('err')} error="UTR must be 12 digits"><Input id={id('err')} aria-invalid defaultValue="3301 9876 543" className="num" /></Field>
        <Field label="Textarea" htmlFor={id('ta')}><Textarea id={id('ta')} defaultValue="Inv 2231" /></Field>
        <Field label="Date range" htmlFor={id('from')}>
          <div className="flex gap-2"><Input id={id('from')} type="date" defaultValue="2026-10-01" /><Input aria-label="To" type="date" defaultValue="2026-10-31" /></div>
        </Field>
        <Field label="Combobox" htmlFor={id('cb')}>
          <Input id={id('cb')} list={id('clients')} placeholder="Search clients…" />
        </Field>
        <datalist id={id('clients')}><option value="Ravi Textiles" /><option value="Kovai Traders" /></datalist>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-4">
        <Switch id={id('sw')} checked={sw} onCheckedChange={setSw} label="Capture on" />
        <Segmented label="Period" value={seg} onChange={setSeg} options={[{ value: 'm', label: 'Month' }, { value: 'y', label: 'Year' }]} />
      </div>

      <H>Badges & confidence</H>
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="ok">✓ Auto-approved</Badge>
        <Badge tone="warn">! Review</Badge>
        <Badge tone="bad">Not in bank</Badge>
        <Badge tone="info">Invited</Badge>
        <Badge>Duplicate</Badge>
        <ConfidenceDot value={0.99} /> <ConfidenceDot value={0.82} /> <ConfidenceDot value={0.6} />
      </div>
      <div className="mt-3 rounded-[var(--radius)] border border-line bg-surface p-2">
        <FieldWithConfidence label="Amount" htmlFor={id('a')} confidence={0.99}><Input id={id('a')} className="num h-10 text-right" defaultValue="3200.00" /></FieldWithConfidence>
        <FieldWithConfidence label="UTR" htmlFor={id('u')} confidence={0.71} flag="UTR has 11 digits" flagTone="bad"><Input id={id('u')} className="num h-10" defaultValue="33019876543" /></FieldWithConfidence>
      </div>

      <H>Cards & stats</H>
      <div className="grid grid-cols-2 gap-3">
        <Stat label="Captured" value="1,284" sub="Oct 2026" />
        <Stat label="Unmatched in bank" value="6" />
        {theme === 'dark' ? <Stat accent label="Needs review" value="14" action={<Button size="sm" variant="primary">Open queue</Button>} /> : <Stat label="Auto-approved" value="1,231" sub="95.9%" />}
        <Card className="p-4"><UsageMeter used={1284} quota={5000} label="Storage" sub="images kept 24 months" /></Card>
      </div>
      <Card className="mt-3">
        <CardHeader title="Card header" action={<Button size="sm" variant="ghost">Action</Button>} />
        <Tabs value={tab} onValueChange={setTab} className="px-2" tabs={[{ value: 'a', label: 'Not in bank (6)' }, { value: 'b', label: 'No screenshot (11)' }]}>
          <TabPanel value="a" className="p-3 text-sm text-text-2">Tab panel A</TabPanel>
          <TabPanel value="b" className="p-3 text-sm text-text-2">Tab panel B</TabPanel>
        </Tabs>
      </Card>

      <H>Data</H>
      <Card className="overflow-hidden">
        <table className="w-full text-sm">
          <thead><tr className="border-b border-line bg-surface-2 text-left"><th className="micro px-3 py-2 font-medium">Date</th><th className="micro px-3 py-2 text-right font-medium">Amount</th><th className="micro px-3 py-2 font-medium">UTR</th></tr></thead>
          <tbody className="divide-y divide-line">
            <tr><td className="num px-3 py-2">28 Oct</td><td className="px-3 py-2 text-right"><Amount paise={320000} /></td><td className="px-3 py-2"><Utr value="330198765432" copy={false} /></td></tr>
            <tr><td className="num px-3 py-2">27 Oct</td><td className="px-3 py-2 text-right"><Amount paise={1250000} /></td><td className="px-3 py-2"><Utr value="330112345678" copy={false} /></td></tr>
          </tbody>
        </table>
      </Card>
      <div className="mt-3">
        <MobileCardList items={[{ id: '1', a: 320000, p: 'Kumar Yarns' }]} keyOf={(x) => x.id} render={(x) => <div className="flex justify-between"><span>{x.p}</span><Amount paise={x.a} /></div>} />
      </div>

      <H>Feedback & states</H>
      <div className="flex flex-col gap-2">
        <Banner tone="bad">WhatsApp is disconnected — new screenshots are not being captured.</Banner>
        <Banner tone="warn">Payment failed. Extraction pauses after the grace period.</Banner>
        <Banner tone="info">Viewing as platform admin (read-only).</Banner>
        <div className="flex gap-2"><Skeleton className="h-10 flex-1" /><Skeleton className="h-10 w-24" /></div>
        <Card><EmptyState icon={<Inbox size={22} strokeWidth={1.5} />} title="All caught up" body="Nothing needs review." action={<Button variant="secondary">Open ledger</Button>} /></Card>
        <div className="flex flex-wrap gap-3"><KeyboardHint keys={['J', 'K']} label="next/prev" /><KeyboardHint keys={['⌘', 'K']} label="search" /></div>
        <StepWizard steps={['Firm', 'Connect WhatsApp', 'Map groups', 'Done']} current={1} />
      </div>

      <H>Media</H>
      <div className="grid gap-3 sm:grid-cols-2">
        <ImageViewer src={SAMPLE_IMG} alt="Sample screenshot" className="h-72" />
        <QRPanel qr={null} status="◌ Waiting for scan" />
      </div>

      <H>Overlays</H>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" onClick={() => setDlg(true)}>Dialog</Button>
        <Button variant="secondary" onClick={() => setSheet(true)}>Sheet</Button>
        <Button variant="secondary" onClick={() => setCmd(true)}>Command palette</Button>
        <Button variant="secondary" onClick={() => toast({ text: 'Approved · 7f3aQ9xL', action: { label: 'Undo', onClick: () => {} } })}>Toast</Button>
      </div>
      <Dialog open={dlg} onOpenChange={setDlg} title="3 rows still need review" description="Export anyway or review first?" footer={<Button variant="primary" onClick={() => setDlg(false)}>Export anyway</Button>} />
      <Sheet open={sheet} onOpenChange={setSheet} title="Transaction"><div className="p-5 text-sm text-text-2">Side sheet on desktop, bottom sheet on mobile.</div></Sheet>
      <CommandPalette open={cmd} onOpenChange={setCmd} items={[{ id: 'r', label: 'Review', group: 'Go to', onSelect: () => {} }, { id: 'l', label: 'Ledger', group: 'Go to', onSelect: () => {} }]} />
    </div>
  );
}
