'use client';
import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Button, Card, CardHeader, Field, Input, PageHeader, useToast } from '@ledgerlens/ui';
import { api } from '../../shared/ui/fetch';
import { ChangePasswordCard } from '../../settings/ui/change-password';
import type { OwnerWhatsapp } from '../server/whatsapp';
import type { OwnerKanakku } from '../server/kanakku';
import { KanakkuCard } from './kanakku-card';
import { WhatsappCard } from './whatsapp-card';

export type Business = { name: string; gstin: string; contactName: string; phone: string; email: string; loginEmail: string };

/** User login · Settings: business details, WhatsApp and password. */
export function OwnerSettings({ business, whatsapp, kanakku, kanakkuResult }: { business: Business; whatsapp: OwnerWhatsapp; kanakku: OwnerKanakku; kanakkuResult?: string }) {
  const router = useRouter();
  const toast = useToast();
  const [err, setErr] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  return (
    <>
      <PageHeader title="Settings" meta={`Signed in as ${business.loginEmail}`} />
      <div className="grid gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader title="Business details" />
          <form
            className="flex flex-col gap-4 p-4"
            onSubmit={async (e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              setErr(null);
              setBusy(true);
              try {
                await api('/api/my/business', { method: 'PUT', json: { name: f.get('name'), gstin: f.get('gstin'), contactName: f.get('contact'), phone: f.get('phone'), email: f.get('email') } });
                toast({ text: 'Saved' });
                router.refresh();
              } catch (x) {
                setErr((x as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            <Field label="Business name" htmlFor="b-name"><Input id="b-name" name="name" required minLength={2} defaultValue={business.name} /></Field>
            <Field label="GSTIN (if registered)" htmlFor="b-gstin"><Input id="b-gstin" name="gstin" className="uppercase" maxLength={15} defaultValue={business.gstin} /></Field>
            <Field label="Contact person" htmlFor="b-contact"><Input id="b-contact" name="contact" defaultValue={business.contactName} /></Field>
            <Field label="Phone" htmlFor="b-phone"><Input id="b-phone" name="phone" inputMode="tel" defaultValue={business.phone} /></Field>
            <Field label="Email for reports" htmlFor="b-email"><Input id="b-email" name="email" type="email" defaultValue={business.email} /></Field>
            {err ? <p role="alert" className="text-sm text-bad">{err}</p> : null}
            <div className="flex justify-end"><Button type="submit" variant="primary" loading={busy} disabled={busy}>Save</Button></div>
          </form>
        </Card>
        <div className="flex flex-col gap-5">
          {kanakku ? <KanakkuCard initial={kanakku} result={kanakkuResult} /> : null}
          <WhatsappCard initial={whatsapp} />
          <ChangePasswordCard />
        </div>
      </div>
    </>
  );
}
