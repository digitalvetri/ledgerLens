'use client';
import * as React from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { RemoveClientButton } from './remove-client';
import { ClearClientData } from './clear-client-data';
import { ClientBankAccounts } from './bank-accounts';
import { ClientPortalLogin } from './portal-login';
import { ClientBusinessType } from './business-type';
import { ClientDocuments } from './client-documents';
import { Amount, Badge, Button, Card, Dialog, EmptyState, Field, Input, PageHeader, Segmented, Stat, TabPanel, Tabs, Textarea, useToast } from '@ledgerlens/ui';
import { FileText, MessageSquareText, Trash2, Upload } from 'lucide-react';
import { api } from '../../shared/ui/fetch';
import { useExport } from '../../shared/ui/use-export';
import { istDate, istDateTime } from '../../shared/ui/format';
import { periodLabel } from '../../shared/server/period';

type Props = {
  period: string;
  client: { id: string; name: string; code: string | null; gstin: string | null; notes: string | null; companyName: string | null; contactName: string | null; email: string | null; phone: string | null };
  groups: { id: string; name: string; captureEnabled: boolean; botIsAdmin: boolean }[];
  stats: { total: number; review: number; inPaise: number; outPaise: number; unmatched: number };
  statements: { id: string; bank: string; rows: number; from: string | null; to: string | null; status: string }[];
  exports: { id: string; status: string; fileName: string | null; createdAt: string }[];
  photos: Photo[];
  canReview: boolean;
  canManage: boolean;
  canExport: boolean;
};

type Photo = { id: string; status: string; sender: string | null; at: string; caption: string | null; error: string | null; hasImage: boolean; isPdf: boolean; docName: string | null; txnId: string | null; duplicate: boolean; /** the words of a typed message; null for a photo or file */ text: string | null };

const PHOTO_STATUS: Record<string, { label: string; tone: 'neutral' | 'ok' | 'warn' | 'bad' | 'info' }> = {
  received: { label: 'Received', tone: 'info' },
  queued: { label: 'Queued', tone: 'info' },
  processing: { label: 'Reading…', tone: 'info' },
  extracted: { label: 'Payment read', tone: 'ok' },
  not_payment: { label: 'Not a payment', tone: 'neutral' },
  awaiting_key: { label: 'Waiting for API key', tone: 'warn' },
  failed: { label: 'Failed', tone: 'bad' },
  statement: { label: 'Bank statement', tone: 'info' },
  document: { label: 'Document', tone: 'ok' },
  not_entry: { label: 'Chat', tone: 'neutral' },
};

/** "Other images" (§5.1): a person's correction always wins over the AI's classification. */
function RerouteButtons({ id }: { id: string }) {
  const toast = useToast();
  const router = useRouter();
  const [busy, setBusy] = React.useState<string | null>(null);
  async function go(as: 'statement' | 'bill') {
    setBusy(as);
    try {
      await api(`/api/captures/${id}/reroute`, { json: { as } });
      toast({ text: as === 'statement' ? 'Sent to Statements — it will be read shortly' : 'Reading it again as a bill' });
      router.refresh();
    } catch (e) {
      toast({ text: (e as Error).message });
    } finally {
      setBusy(null);
    }
  }
  return (
    <div className="mt-1 flex flex-col gap-1.5">
      <Button size="sm" variant="secondary" className="min-h-10 w-full" loading={busy === 'statement'} onClick={() => go('statement')}>This is a bank statement</Button>
      <Button size="sm" variant="secondary" className="min-h-10 w-full" loading={busy === 'bill'} onClick={() => go('bill')}>This is a bill</Button>
    </div>
  );
}

/** Deletes a photo / file for good, with its Ledger entry; a Books voucher made from it is cancelled. */
function DeletePhotoButton({ id, inLedger, what }: { id: string; inLedger: boolean; what: 'photo' | 'message' }) {
  const toast = useToast();
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  async function remove() {
    setBusy(true);
    try {
      const r = await api<{ booksVouchersCancelled: number }>(`/api/captures/${id}`, { method: 'DELETE' });
      setOpen(false);
      toast({ text: r.booksVouchersCancelled ? 'Deleted — its Books voucher was cancelled' : 'Deleted' });
      router.refresh();
    } catch (e) {
      toast({ text: (e as Error).message, tone: 'bad' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      title={`Delete this ${what}?`}
      trigger={
        <Button type="button" size="sm" variant="ghost" className={inLedger ? '' : 'ml-auto'} aria-label={`Delete ${what}`} title={`Delete ${what}`}>
          <Trash2 size={15} strokeWidth={1.5} />
        </Button>
      }
    >
      <div className="flex flex-col gap-4 text-sm text-text-2">
        <ul className="list-disc space-y-1 pl-5">
          <li>The {what} and what was read from it are deleted.</li>
          {inLedger ? <li>Its Ledger entry is deleted, and a Books voucher made from it is cancelled.</li> : null}
          <li>This cannot be undone. If it is needed again, send it in the WhatsApp group again.</li>
        </ul>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
          <Button type="button" variant="danger" loading={busy} onClick={remove}>Delete</Button>
        </div>
      </div>
    </Dialog>
  );
}

/** Turns the raw extractor error into something a person can act on; the full text stays in the tooltip. */
function PhotoError({ error }: { error: string }) {
  const keyProblem = /\b401\b|authentication_error|invalid x-api-key/i.test(error);
  const noCredit = /credit balance|billing/i.test(error);
  if (keyProblem || noCredit) {
    return (
      <span className="text-bad" title={error}>
        {keyProblem ? 'The AI API key is invalid.' : 'The AI account is out of credit.'}{' '}
        <Link className="underline" href="/settings/api-keys">Fix in Settings → API keys</Link>
      </span>
    );
  }
  return <span className="line-clamp-2 text-bad" title={error}>Could not read this photo: {error}</span>;
}

/** Upload payment screenshots / bills / invoices by hand — same reading as a WhatsApp photo. */
function UploadPhotos({ clientId }: { clientId: string }) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = React.useState(false);
  const [files, setFiles] = React.useState<{ file: File; caption: string }[]>([]);
  const [busy, setBusy] = React.useState(false);
  const [drag, setDrag] = React.useState(false);
  const add = (list: FileList | null) => setFiles((x) => [...x, ...Array.from(list ?? []).map((file) => ({ file, caption: '' }))].slice(0, 30));
  async function send() {
    setBusy(true);
    try {
      const fd = new FormData();
      fd.set('clientId', clientId);
      for (const f of files) {
        fd.append('files', f.file);
        fd.append('captions', f.caption.trim());
      }
      const r = await fetch('/api/captures/upload', { method: 'POST', body: fd });
      const j = (await r.json().catch(() => ({}))) as { ids?: string[]; skipped?: { name: string; reason: string }[]; error?: string };
      if (!r.ok && !j.ids?.length) throw new Error(j.skipped?.[0] ? `${j.skipped[0].name}: ${j.skipped[0].reason}` : (j.error ?? 'Upload failed'));
      toast({ text: `${j.ids?.length ?? 0} file${j.ids?.length === 1 ? '' : 's'} uploaded — reading now${j.skipped?.length ? ` · ${j.skipped.length} skipped` : ''}` });
      setFiles([]);
      setOpen(false);
      router.refresh();
    } catch (e) {
      toast({ text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Button variant="secondary" className="min-h-11" onClick={() => setOpen(true)}>
        <Upload size={15} /> Upload photos or bills
      </Button>
      <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) setFiles([]); }} title="Upload photos or bills">
        <div className="flex flex-col gap-3">
          <p className="text-sm text-text-2">Payment screenshots, bill or invoice photos, or PDF invoices. They are read the same way as photos sent in WhatsApp and added to the books. Add a caption to say what each one is, as you would in WhatsApp.</p>
          <label
            onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
            onDragLeave={() => setDrag(false)}
            onDrop={(e) => { e.preventDefault(); setDrag(false); add(e.dataTransfer.files); }}
            className={`flex min-h-36 cursor-pointer flex-col items-center justify-center gap-2 rounded-[var(--radius)] border-2 border-dashed px-4 py-6 text-center text-sm ${drag ? 'border-gold bg-gold-tint' : 'border-line-strong text-text-2 hover:bg-surface-2'}`}
          >
            <Upload size={22} strokeWidth={1.5} />
            <span><span className="font-medium text-text">Choose files</span> or drag them here</span>
            <span className="text-[12px] text-text-3">JPG, PNG, WEBP up to 10 MB · PDF up to 20 MB · up to 30 at once</span>
            <input type="file" multiple accept="image/*,application/pdf" className="sr-only" onChange={(e) => { add(e.target.files); e.target.value = ''; }} />
          </label>
          {files.length ? (
            <ul className="max-h-72 overflow-y-auto rounded-[var(--radius-sm)] border border-line text-[13px]">
              {files.map((f, i) => (
                <li key={`${f.file.name}-${i}`} className="border-b border-line px-3 py-2 last:border-0">
                  <div className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate">{f.file.name}</span>
                    <span className="num text-text-3">{(f.file.size / 1024 / 1024).toFixed(1)} MB</span>
                    <button type="button" className="min-h-8 px-2 text-text-3 hover:text-bad" aria-label={`Remove ${f.file.name}`} onClick={() => setFiles((x) => x.filter((_, j) => j !== i))}>✕</button>
                  </div>
                  <Input
                    aria-label={`Caption for ${f.file.name}`}
                    className="mt-1.5"
                    placeholder="Caption (optional) — e.g. Rent paid to Ravi 5000"
                    value={f.caption}
                    maxLength={1000}
                    onChange={(e) => setFiles((x) => x.map((y, j) => (j === i ? { ...y, caption: e.target.value } : y)))}
                  />
                </li>
              ))}
            </ul>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" className="min-h-11" onClick={() => setOpen(false)}>Cancel</Button>
            <Button variant="accent" className="min-h-11" disabled={!files.length} loading={busy} onClick={send}>
              <Upload size={15} /> Upload {files.length || ''} file{files.length === 1 ? '' : 's'}
            </Button>
          </div>
        </div>
      </Dialog>
    </>
  );
}

/** Type what happened for this client, with no file — read exactly like the same words sent in its WhatsApp group. */
function SendMessage({ clientId }: { clientId: string }) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = React.useState(false);
  const [text, setText] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  async function send() {
    setBusy(true);
    try {
      await api('/api/captures/message', { json: { clientId, text } });
      toast({ text: 'Message sent — reading now' });
      setText('');
      setOpen(false);
      router.refresh();
    } catch (e) {
      toast({ text: (e as Error).message, tone: 'bad' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Button variant="secondary" className="min-h-11" onClick={() => setOpen(true)}>
        <MessageSquareText size={15} /> Send a message
      </Button>
      <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) setText(''); }} title="Send a message">
        <div className="flex flex-col gap-3">
          <p className="text-sm text-text-2">No paper? Write what happened. It is read the same way as a message sent in this client's WhatsApp group.</p>
          <Textarea aria-label="Message" className="min-h-28" placeholder="e.g. Paid Ravi 5000 cash for rent · SBI balance 45,000" value={text} maxLength={2000} onChange={(e) => setText(e.target.value)} />
          <div className="flex justify-end gap-2">
            <Button variant="ghost" className="min-h-11" onClick={() => setOpen(false)}>Cancel</Button>
            <Button variant="accent" className="min-h-11" disabled={!text.trim()} loading={busy} onClick={send}>Send message</Button>
          </div>
        </div>
      </Dialog>
    </>
  );
}

function PhotoGrid({ photos: sent, canReview, clientId }: { photos: Photo[]; canReview: boolean; clientId: string }) {
  const [filter, setFilter] = React.useState<'all' | 'duplicates' | 'other'>('all');
  if (!sent.length)
    return (
      <EmptyState
        title="No photos yet"
        body="Photos, bills and files sent in this client's WhatsApp group appear here. You can also upload them yourself."
        action={canReview ? <div className="flex flex-wrap justify-center gap-2"><UploadPhotos clientId={clientId} /><SendMessage clientId={clientId} /></div> : undefined}
      />
    );
  // Every photo is on exactly one tab: a copy under Duplicates, a picture that is no payment or bill under Other images.
  const duplicates = sent.filter((p) => p.duplicate);
  const all = sent.filter((p) => !p.duplicate && p.status !== 'not_payment');
  const others = sent.filter((p) => !p.duplicate && p.status === 'not_payment');
  const photos = filter === 'other' ? others : filter === 'duplicates' ? duplicates : all;
  return (
    <>
    <div className="mb-3 flex flex-wrap items-center gap-2">
      <Segmented label="Show" value={filter} onChange={setFilter} options={[{ value: 'all', label: `All (${all.length})` }, { value: 'duplicates', label: `Duplicates (${duplicates.length})` }, { value: 'other', label: `Other images (${others.length})` }]} />
      {filter === 'other' ? <span className="text-[12px] text-text-3">Pictures the AI did not see as a payment or bill. Correct it if needed.</span> : null}
      {filter === 'duplicates' ? <span className="text-[12px] text-text-3">Already received before. Not counted in the Ledger or Books.</span> : null}
      {canReview ? <span className="ml-auto flex flex-wrap gap-2"><UploadPhotos clientId={clientId} /><SendMessage clientId={clientId} /></span> : null}
    </div>
    {!photos.length ? <EmptyState title={filter === 'duplicates' ? 'No duplicates' : filter === 'other' ? 'No other images' : 'No photos'} body={filter === 'duplicates' ? 'Nothing was sent twice.' : filter === 'other' ? 'Everything sent was read as a payment, bill or statement.' : 'Everything sent is under Duplicates or Other images.'} /> : null}
    <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
      {photos.map((ph) => {
        const st = PHOTO_STATUS[ph.status] ?? { label: ph.status, tone: 'neutral' as const };
        const src = `/api/captures/${ph.id}/image`;
        return (
          <li key={ph.id} className="overflow-hidden rounded-[var(--radius-lg)] border border-line bg-surface">
            {ph.text != null ? (
              <div className="flex aspect-[3/4] flex-col items-center justify-center gap-3 overflow-hidden bg-surface-2 p-4 text-center">
                <MessageSquareText size={24} strokeWidth={1.5} className="shrink-0 text-text-3" />
                <p className="line-clamp-[10] whitespace-pre-wrap break-words text-sm text-text">{ph.text}</p>
              </div>
            ) : ph.hasImage && ph.isPdf ? (
              <a href={`${src}?original=1`} target="_blank" rel="noreferrer" className="flex aspect-[3/4] flex-col items-center justify-center gap-2 bg-surface-2 p-3 text-center text-[12px] text-text-2">
                <FileText size={28} strokeWidth={1.5} /> <span className="line-clamp-2 break-all">{ph.docName ?? 'PDF document'}</span>
              </a>
            ) : ph.hasImage ? (
              <a href={`${src}?original=1`} target="_blank" rel="noreferrer" className="block aspect-[3/4] bg-surface-2">
                {/* eslint-disable-next-line @next/next/no-img-element -- served through an auth-checked route */}
                <img src={src} alt={`Photo from ${ph.sender ?? 'unknown sender'}`} loading="lazy" className="h-full w-full object-cover object-top" />
              </a>
            ) : (
              <div className="flex aspect-[3/4] items-center justify-center bg-surface-2 text-[12px] text-text-3">Image not available</div>
            )}
            <div className="flex flex-col gap-1 p-2.5 text-[12px]">
              <div className="flex items-center gap-2">
                {ph.duplicate ? <Badge tone="neutral">Duplicate</Badge> : <Badge tone={st.tone}>{st.label}</Badge>}
                {ph.txnId ? <Link className="ml-auto underline" href={`/t/${ph.txnId}`}>Open</Link> : null}
                {canReview ? <DeletePhotoButton id={ph.id} inLedger={!!ph.txnId} what={ph.text != null ? 'message' : 'photo'} /> : null}
              </div>
              <span className="truncate font-medium">{ph.sender ?? 'Unknown sender'}</span>
              <span className="num text-text-3">{istDateTime(ph.at)}</span>
              {ph.caption ? <span className="line-clamp-2 text-text-2">{ph.caption}</span> : null}
              {ph.status === 'failed' && ph.error ? <PhotoError error={ph.error} /> : null}
              {ph.status === 'awaiting_key' ? <span className="text-text-2">Add your AI key in <Link className="underline" href="/settings/api-keys">Settings → API keys</Link> to read it.</span> : null}
              {ph.status === 'statement' ? <Link className="underline" href={`/statements/${clientId}`}>Open in Statements</Link> : null}
              {canReview && (ph.status === 'not_payment' || ph.status === 'failed') ? <RerouteButtons id={ph.id} /> : null}
            </div>
          </li>
        );
      })}
    </ul>
    </>
  );
}

export function ClientDetail(p: Props) {
  const router = useRouter();
  const toast = useToast();
  const initialTab = useSearchParams().get('tab');
  const [tab, setTab] = React.useState(initialTab === 'photos' || initialTab === 'documents' || initialTab === 'statements' || initialTab === 'groups' ? initialTab : 'overview');
  const { start, busy } = useExport();
  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    try {
      await api(`/api/clients/${p.client.id}`, { method: 'PATCH', json: { name: f.get('name'), company_name: f.get('company_name'), contact_name: f.get('contact_name'), email: f.get('email'), phone: f.get('phone'), code: f.get('code'), gstin: f.get('gstin'), notes: f.get('notes') } });
      toast({ text: 'Saved' });
      router.refresh();
    } catch (err) {
      toast({ text: (err as Error).message });
    }
  }
  return (
    <>
      <PageHeader
        title={p.client.name}
        meta={<><Link className="underline underline-offset-2" href="/clients">Clients</Link>{p.client.code ? ` · ${p.client.code}` : ''}{p.client.gstin ? ` · GSTIN ${p.client.gstin}` : ''}</>}
        actions={p.canExport ? <Button variant="accent" loading={busy} onClick={() => start({ scope: 'client', kind: 'xlsx', period: p.period, clientId: p.client.id })}>Export client workbook</Button> : null}
      />
      <Tabs value={tab} onValueChange={setTab} tabs={[{ value: 'overview', label: 'Overview' }, { value: 'photos', label: `Photos (${p.photos.length})` }, { value: 'documents', label: 'Documents' }, { value: 'groups', label: `Groups (${p.groups.length})` }, { value: 'statements', label: 'Statements' }, { value: 'exports', label: 'Exports' }, ...(p.canManage ? [{ value: 'settings', label: 'Settings' }, { value: 'clear', label: 'Clear data' }] : [])]}>
        <TabPanel value="overview" className="pt-5">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label={`${periodLabel(p.period)} transactions`} value={p.stats.total} />
            <Stat label="Needs review" value={p.stats.review} sub={p.stats.review ? <Link className="underline" href={`/review?client=${p.client.id}`}>Review now</Link> : 'None'} />
            <Stat label="In / Out" value={<Amount paise={p.stats.inPaise} />} sub={<>Out <Amount paise={p.stats.outPaise} /></>} />
            <Stat label="Not in bank" value={p.stats.unmatched} sub={<Link className="underline" href={`/recon?client=${p.client.id}`}>Reconciliation</Link>} />
          </div>
          <div className="mt-4">
            <Link className="text-sm underline underline-offset-2" href={`/ledger?client=${p.client.id}&period=${p.period}`}>Open {p.client.name}&apos;s ledger →</Link>
          </div>
        </TabPanel>
        <TabPanel value="photos" className="pt-5">
          <PhotoGrid photos={p.photos} canReview={p.canReview} clientId={p.client.id} />
        </TabPanel>
        <TabPanel value="documents" className="pt-5">
          <ClientDocuments clientId={p.client.id} canEdit={p.canReview} />
        </TabPanel>
        <TabPanel value="groups" className="pt-5">
          <Card>
            {p.groups.length ? (
              <ul className="divide-y divide-line">
                {p.groups.map((g) => (
                  <li key={g.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                    <span className="font-medium">{g.name}</span>
                    <Badge tone={g.captureEnabled ? 'ok' : 'neutral'}>{g.captureEnabled ? 'Capturing' : 'Off'}</Badge>
                    {!g.botIsAdmin ? <span className="text-[12px] text-text-3">Not admin — no group link in exports</span> : null}
                    <span className="ml-auto flex gap-2">
                      <Link className="text-sm underline" href={`/ledger?group=${g.id}&period=${p.period}`}>Ledger</Link>
                      {p.canExport ? <button className="text-sm underline" onClick={() => start({ scope: 'group', kind: 'xlsx', period: p.period, groupId: g.id })}>Download .xlsx</button> : null}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState title="No groups mapped" body="Map a WhatsApp group to this client." action={<Link className="underline" href="/clients/groups">Map groups</Link>} />
            )}
          </Card>
        </TabPanel>
        <TabPanel value="statements" className="pt-5">
          <Card>
            {p.statements.length ? (
              <ul className="divide-y divide-line">
                {p.statements.map((s) => (
                  <li key={s.id} className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
                    <span className="font-medium">{s.bank}</span>
                    <span className="num text-text-2">{istDate(s.from)} – {istDate(s.to)}</span>
                    <span className="num text-text-3">{s.rows} lines</span>
                    <Badge tone={s.status === 'reconciled' ? 'ok' : 'neutral'}>{s.status}</Badge>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState title="No bank statements" body="Upload a CSV or XLSX statement to reconcile screenshots against the bank." action={<Link className="underline" href={`/recon?client=${p.client.id}&upload=1`}>Upload statement</Link>} />
            )}
          </Card>
        </TabPanel>
        <TabPanel value="exports" className="pt-5">
          <Card>
            {p.exports.length ? (
              <ul className="divide-y divide-line">
                {p.exports.map((e) => (
                  <li key={e.id} className="flex items-center gap-3 px-4 py-3 text-sm">
                    <span className="num truncate">{e.fileName ?? '—'}</span>
                    <span className="num text-text-3">{istDateTime(e.createdAt)}</span>
                    {e.status === 'ready' ? <a className="ml-auto underline" href={`/api/exports/${e.id}/download`}>Download</a> : <Badge className="ml-auto">{e.status}</Badge>}
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState title="No client exports yet" body="Use “Export client workbook” for all of this client's groups in one file." />
            )}
          </Card>
        </TabPanel>
        {p.canManage ? (
          <TabPanel value="settings" className="pt-5">
            <Card className="max-w-xl p-5">
              <form onSubmit={save} className="flex flex-col gap-4">
                <Field label="Name" htmlFor="name"><Input id="name" name="name" defaultValue={p.client.name} required /></Field>
                <Field label="Company name" htmlFor="company_name"><Input id="company_name" name="company_name" defaultValue={p.client.companyName ?? ''} placeholder="Registered business name" /></Field>
                <Field label="WhatsApp group" htmlFor="group_name"><Input id="group_name" readOnly value={p.groups.map((g) => g.name).join(', ') || 'Not linked to a group'} /></Field>
                <Field label="Contact person" htmlFor="contact_name"><Input id="contact_name" name="contact_name" defaultValue={p.client.contactName ?? ''} /></Field>
                <Field label="Email" htmlFor="email"><Input id="email" name="email" type="email" defaultValue={p.client.email ?? ''} /></Field>
                <Field label="Contact number" htmlFor="phone"><Input id="phone" name="phone" type="tel" defaultValue={p.client.phone ?? ''} placeholder="+91 98xxxxxxxx" /></Field>
                <Field label="Code" htmlFor="code"><Input id="code" name="code" defaultValue={p.client.code ?? ''} /></Field>
                <Field label="GSTIN" htmlFor="gstin"><Input id="gstin" name="gstin" defaultValue={p.client.gstin ?? ''} className="uppercase" /></Field>
                <Field label="Notes" htmlFor="notes"><Textarea id="notes" name="notes" defaultValue={p.client.notes ?? ''} /></Field>
                <div className="flex justify-between">
                  <RemoveClientButton id={p.client.id} name={p.client.name} groups={p.groups.length} redirectTo="/clients" label="Remove client" />
                  <Button type="submit" variant="primary">Save</Button>
                </div>
              </form>
            </Card>
            <ClientBusinessType clientId={p.client.id} />
            <ClientPortalLogin clientId={p.client.id} />
            <ClientBankAccounts clientId={p.client.id} />
          </TabPanel>
        ) : null}
        {p.canManage ? (
          <TabPanel value="clear" className="pt-5">
            <ClearClientData id={p.client.id} name={p.client.name} />
          </TabPanel>
        ) : null}
      </Tabs>
    </>
  );
}
