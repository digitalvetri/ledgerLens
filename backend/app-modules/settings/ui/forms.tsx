'use client';
import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Button, Card, Field, Input, Segmented, Switch, Textarea, useToast } from '@ledgerlens/ui';
import type { FirmSettings } from '@ledgerlens/db/schema';
import { api } from '../../shared/ui/fetch';

function useSave() {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = React.useState(false);
  const save = async (body: unknown) => {
    setBusy(true);
    try {
      await api('/api/firm', { method: 'PATCH', json: body });
      toast({ text: 'Saved' });
      router.refresh();
    } catch (e) {
      toast({ text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };
  return { save, busy };
}

export function FirmProfileForm({ name, gstin, readOnly }: { name: string; gstin: string | null; readOnly: boolean }) {
  const { save, busy } = useSave();
  return (
    <Card className="max-w-xl p-5">
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          void save({ name: f.get('name'), gstin: String(f.get('gstin') ?? '') });
        }}
      >
        <Field label="Firm name" htmlFor="name"><Input id="name" name="name" defaultValue={name} disabled={readOnly} required /></Field>
        <Field label="GSTIN" htmlFor="gstin" hint="Printed on GST invoices."><Input id="gstin" name="gstin" defaultValue={gstin ?? ''} disabled={readOnly} className="uppercase" maxLength={15} /></Field>
        {!readOnly ? <div className="flex justify-end"><Button type="submit" variant="primary" loading={busy}>Save</Button></div> : null}
      </form>
    </Card>
  );
}

export function ExtractionForm({ s, readOnly }: { s: FirmSettings; readOnly: boolean }) {
  const { save, busy } = useSave();
  const [t, setT] = React.useState(s.auto_approve_threshold);
  const [react, setReact] = React.useState(s.react_on_capture);
  const [link, setLink] = React.useState(s.include_group_link_in_exports);
  return (
    <Card className="max-w-xl p-5">
      <form
        className="flex flex-col gap-5"
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          const max = Math.round(Number(String(f.get('max')).replace(/[^\d.]/g, '')) * 100);
          void save({ settings: { auto_approve_threshold: t, max_amount_paise: max, react_on_capture: react, include_group_link_in_exports: link, ask_presets: String(f.get('presets')).split('\n').map((x) => x.trim()).filter(Boolean) } });
        }}
      >
        <Field label={`Auto-approve threshold: ${t.toFixed(2)}`} htmlFor="t" hint="Screenshots below this overall confidence (or with any critical flag) go to Review.">
          <input id="t" type="range" min={0.8} max={0.99} step={0.01} value={t} disabled={readOnly} onChange={(e) => setT(Number(e.target.value))} className="h-11 accent-[var(--text)]" />
        </Field>
        <Field label="Maximum amount (₹)" htmlFor="max" hint="Larger amounts are flagged AMOUNT_RANGE.">
          <Input id="max" name="max" inputMode="decimal" className="num" defaultValue={(s.max_amount_paise / 100).toFixed(0)} disabled={readOnly} />
        </Field>
        <div className="flex flex-col gap-1">
          <Switch id="react" checked={react} onCheckedChange={setReact} disabled={readOnly} label="React ✅ / ⚠️ in the group after reading a screenshot" />
          <p className="pl-12 text-[13px] text-warn">Off by default — bot activity in groups raises the risk of WhatsApp restricting the number.</p>
        </div>
        <div className="flex flex-col gap-1">
          <Switch id="link" checked={link} onCheckedChange={setLink} disabled={readOnly} label="Include WhatsApp group link in exports" />
          <p className="pl-12 text-[13px] text-text-3">It is the group&apos;s real invite link — anyone holding the file could join. Only for groups where the number is admin.</p>
        </div>
        <Field label="“Ask in group” presets (one per line)" htmlFor="presets">
          <Textarea id="presets" name="presets" defaultValue={s.ask_presets.join('\n')} disabled={readOnly} className="min-h-32" />
        </Field>
        {!readOnly ? <div className="flex justify-end"><Button type="submit" variant="primary" loading={busy}>Save</Button></div> : null}
      </form>
    </Card>
  );
}

export function RetentionForm({ months, readOnly }: { months: number; readOnly: boolean }) {
  const { save, busy } = useSave();
  const [m, setM] = React.useState(String(months));
  return (
    <Card className="max-w-xl p-5">
      <div className="flex flex-col gap-4">
        <p className="text-[15px] text-text-2">Screenshot images older than this are deleted automatically every night. Ledger rows, edit history and exports are kept.</p>
        <Segmented label="Keep images for" value={m} onChange={setM} options={[{ value: '6', label: '6 months' }, { value: '12', label: '12 months' }, { value: '24', label: '24 months' }, { value: '84', label: '7 years' }]} />
        {!readOnly ? <div className="flex justify-end"><Button variant="primary" loading={busy} onClick={() => save({ settings: { retention_months: Number(m) } })}>Save</Button></div> : null}
      </div>
    </Card>
  );
}

export function Enforce2faForm({ on, readOnly }: { on: boolean; readOnly: boolean }) {
  const { save } = useSave();
  const [v, setV] = React.useState(on);
  return <Switch id="enforce" checked={v} disabled={readOnly} onCheckedChange={(x) => { setV(x); void save({ settings: { enforce_2fa: x } }); }} label="Require two-factor authentication for every member" />;
}
