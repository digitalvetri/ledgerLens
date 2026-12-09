/**
 * /documents/letterhead — the firm's letterhead, printed at the top of every quotation, engagement letter and
 * statutory document whose "Letterhead" switch is on. A partner (admin / owner) edits it and uploads the logo,
 * with a live preview; everyone else sees it read-only.
 *
 * A quotation or letter keeps the letterhead it was written with; statutory documents always print the current one.
 */
import { useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ImagePlus, Trash2 } from 'lucide-react';
import { useAuth } from '../../../platform/auth/AuthContext';
import { can } from '../../../platform/rbac/can';
import { useToast } from '../../../components/Toast';
import { inputClass, QueryState } from '../../../modules/workstation/components';
import { ListHeader } from '../../../modules/workstation/listUi';
import {
  LETTERHEAD_KEY, LOGO_MAX_BYTES, letterheadApi, useFirmLetterhead, type Letterhead, type LetterheadInput,
} from '../../../modules/workstation/letterhead/api';
import { FirmLetterheadBlock } from '../../../modules/workstation/letterhead/components';

const btn = 'h-8 px-3 inline-flex items-center gap-1.5 text-13 rounded-lg border border-neutral-200 bg-white text-neutral-700 hover:bg-neutral-50 disabled:opacity-50';
const btnPrimary = 'h-8 px-4 inline-flex items-center gap-1.5 text-13 font-medium rounded-lg bg-primary text-white hover:bg-primaryHover disabled:opacity-50';

const FIELDS: { key: keyof LetterheadInput; label: string; wide?: boolean; placeholder?: string }[] = [
  { key: 'firm_name', label: 'Firm name', wide: true },
  { key: 'tagline', label: 'Tagline', wide: true, placeholder: 'e.g. Chartered Accountants' },
  { key: 'address_line1', label: 'Address line 1', wide: true },
  { key: 'address_line2', label: 'Address line 2', wide: true },
  { key: 'city', label: 'City' },
  { key: 'state', label: 'State' },
  { key: 'pin', label: 'PIN' },
  { key: 'phone', label: 'Phone' },
  { key: 'email', label: 'Email' },
  { key: 'website', label: 'Website' },
  { key: 'gstin', label: 'GSTIN' },
  { key: 'pan', label: 'PAN' },
];

const toInput = (l: Letterhead): LetterheadInput => ({
  firm_name: l.firm_name, tagline: l.tagline, address_line1: l.address_line1, address_line2: l.address_line2,
  city: l.city, state: l.state, pin: l.pin, phone: l.phone, email: l.email, website: l.website, gstin: l.gstin, pan: l.pan,
});

export function LetterheadPage() {
  const { session } = useAuth();
  const canEdit = can(session?.role.code, 'workstation.engagement.manage', 'organisation');
  const q = useFirmLetterhead();
  return (
    <div className="max-w-[1400px]">
      <Link to="/documents" className="inline-flex items-center gap-1 text-13 text-neutral-500 hover:text-neutral-800 mb-2">
        <ArrowLeft size={14} /> Document formats
      </Link>
      <ListHeader
        title="Letterhead"
        meta={<>Printed at the top of quotations, engagement letters and statutory documents. Each document has its own Letterhead on / off switch.{canEdit ? '' : ' Only a partner can change it.'}</>}
      />
      <QueryState query={q}>{(lh) => <Editor key={lh.updated_at} lh={lh} canEdit={canEdit} />}</QueryState>
    </div>
  );
}

function Editor({ lh, canEdit }: { lh: Letterhead; canEdit: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  // Keyed on updated_at by the parent: a save (or a logo change) remounts with the server's copy.
  const [draft, setDraft] = useState<LetterheadInput>(() => toInput(lh));
  const fileRef = useRef<HTMLInputElement>(null);

  const done = (l: Letterhead, msg: string) => {
    qc.setQueryData(LETTERHEAD_KEY, l);
    toast.push('success', msg);
  };
  const fail = (e: unknown) => toast.push('error', (e as { message?: string })?.message ?? 'That could not be saved.');
  const save = useMutation({ mutationFn: () => letterheadApi.update(draft), onSuccess: (l) => done(l, 'Letterhead saved'), onError: fail });
  const upload = useMutation({ mutationFn: (dataUrl: string) => letterheadApi.uploadLogo(dataUrl), onSuccess: (l) => done(l, 'Logo uploaded'), onError: fail });
  const removeLogo = useMutation({ mutationFn: () => letterheadApi.removeLogo(), onSuccess: (l) => done(l, 'Logo removed'), onError: fail });

  const dirty = JSON.stringify(draft) !== JSON.stringify(toInput(lh));
  const busy = save.isPending || upload.isPending || removeLogo.isPending;

  function pick(file: File | undefined) {
    if (!file) return;
    if (!['image/png', 'image/jpeg'].includes(file.type)) { toast.push('error', 'Upload a PNG or JPG image.'); return; }
    if (file.size > LOGO_MAX_BYTES) { toast.push('error', 'The logo is larger than 500 KB. Use a smaller image.'); return; }
    const reader = new FileReader();
    reader.onload = () => upload.mutate(String(reader.result));
    reader.readAsDataURL(file);
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,460px)_1fr] gap-4 items-start">
      <section className="dash-card p-4 space-y-4">
        <fieldset disabled={!canEdit || busy} className="grid grid-cols-2 gap-3">
          {FIELDS.map((f) => (
            <Field key={f.key} label={f.label} wide={f.wide}>
              <input
                value={draft[f.key]}
                placeholder={f.placeholder}
                onChange={(e) => setDraft((d) => ({ ...d, [f.key]: e.target.value }))}
                className={inputClass}
                aria-label={f.label}
              />
            </Field>
          ))}
        </fieldset>

        <div className="space-y-2">
          <div className="text-12 text-neutral-500">Logo (PNG or JPG, up to 500 KB)</div>
          <div className="flex items-center gap-2 flex-wrap">
            {lh.logo_url ? (
              // eslint-disable-next-line @next/next/no-img-element -- the firm's uploaded logo
              <img src={lh.logo_url} alt="Firm logo" className="h-10 w-auto rounded border border-neutral-200 bg-white p-1" />
            ) : <span className="text-13 text-neutral-500">No logo</span>}
            {canEdit ? (
              <>
                <input ref={fileRef} type="file" accept="image/png,image/jpeg" className="hidden"
                  onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }} />
                <button type="button" className={btn} disabled={busy} onClick={() => fileRef.current?.click()}>
                  <ImagePlus size={14} /> {lh.has_logo ? 'Replace logo' : 'Upload logo'}
                </button>
                {lh.has_logo ? (
                  <button type="button" className={btn} disabled={busy} onClick={() => removeLogo.mutate()}>
                    <Trash2 size={14} /> Remove
                  </button>
                ) : null}
              </>
            ) : null}
          </div>
        </div>

        {canEdit ? (
          <div className="flex items-center gap-2 pt-1">
            <button type="button" className={btnPrimary} disabled={!dirty || busy || !draft.firm_name.trim()} onClick={() => save.mutate()}>
              {save.isPending ? 'Saving…' : 'Save letterhead'}
            </button>
            {dirty ? <button type="button" className={btn} disabled={busy} onClick={() => setDraft(toInput(lh))}>Discard changes</button> : null}
          </div>
        ) : null}
      </section>

      <section className="dash-card p-4 min-w-0">
        <div className="text-12 text-neutral-500 mb-2">Preview</div>
        <div className="bg-white border border-neutral-200 rounded-md shadow-card px-10 py-8" style={{ fontFamily: 'Arial, Helvetica, sans-serif', fontSize: '11pt' }}>
          <FirmLetterheadBlock lh={{ ...lh, ...draft }} />
          <div className="space-y-2 mt-4" aria-hidden>
            {[92, 100, 84, 96, 60].map((w, i) => <div key={i} className="h-2 rounded bg-neutral-100" style={{ width: `${w}%` }} />)}
          </div>
        </div>
      </section>
    </div>
  );
}

function Field({ label, wide, children }: { label: string; wide?: boolean; children: ReactNode }) {
  return (
    <label className={`block ${wide ? 'col-span-2' : ''}`}>
      <span className="text-12 text-neutral-500">{label}</span>
      {children}
    </label>
  );
}
