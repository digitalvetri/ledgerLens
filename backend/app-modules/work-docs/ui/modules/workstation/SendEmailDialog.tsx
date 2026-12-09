import { useState } from 'react';
import { Download } from 'lucide-react';
import { Button } from '../../components/Button';
import { useToast } from '../../components/Toast';
import { Field, Modal, inputClass, textareaClass } from './components';
import { downloadPdf, pdfPathFor } from './share';

/**
 * "Send by email" for a quotation or engagement letter. LedgerLens serves the PDF only to signed-in members, so
 * the email is written in the member's own mail app (mailto:) and the PDF — downloaded here — is attached there.
 */
export type EmailKind = 'quotation' | 'invoice' | 'engagement';

const split = (v: string) => v.split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean);

export function SendEmailDialog({ open, onClose, kind, id, to, subject, message }: {
  open: boolean;
  onClose: () => void;
  kind: EmailKind;
  id: string;
  to: string | null | undefined;
  subject: string;
  message: string;
}) {
  const toast = useToast();
  const [v, setV] = useState({ to: to ?? '', cc: '', subject, message });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const download = async () => {
    setBusy(true);
    try {
      await downloadPdf(pdfPathFor(kind, id), `${(v.subject || kind).replace(/[^\w.-]+/g, '_')}.pdf`);
    } catch (e) {
      toast.push('error', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const submit = () => {
    const bad = [...split(v.to), ...split(v.cc)].find((x) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x));
    if (!split(v.to).length) return setError('Add at least one recipient.');
    if (bad) return setError(`"${bad}" is not a valid email address.`);
    if (!v.subject.trim()) return setError('Subject is required.');
    setError(null);
    const q = new URLSearchParams();
    if (split(v.cc).length) q.set('cc', split(v.cc).join(','));
    q.set('subject', v.subject);
    q.set('body', v.message);
    window.location.href = `mailto:${split(v.to).join(',')}?${q.toString().replace(/\+/g, '%20')}`;
    onClose();
  };

  return (
    <Modal open={open} title="Send by email" onClose={onClose} width="w-[600px]" footer={
      <div className="flex justify-end gap-2">
        <Button size="sm" onClick={onClose}>Cancel</Button>
        <Button size="sm" variant="primary" onClick={submit}>Open email</Button>
      </div>
    }>
      <div className="p-4 space-y-3">
        <p className="text-12 text-neutral-500">Your email app opens with this message. Download the PDF first and attach it there.</p>
        {error ? <div className="border-l-2 border-red pl-3 text-13 text-red">{error}</div> : null}
        <Field label="To" hint="Separate several addresses with commas.">
          <input className={inputClass} value={v.to} onChange={(e) => setV({ ...v, to: e.target.value })} autoFocus />
        </Field>
        <Field label="CC">
          <input className={inputClass} value={v.cc} onChange={(e) => setV({ ...v, cc: e.target.value })} />
        </Field>
        <Field label="Subject">
          <input className={inputClass} value={v.subject} onChange={(e) => setV({ ...v, subject: e.target.value })} />
        </Field>
        <Field label="Message">
          <textarea className={`${textareaClass} min-h-[160px]`} value={v.message} onChange={(e) => setV({ ...v, message: e.target.value })} />
        </Field>
        <Button size="sm" onClick={download} disabled={busy}>
          <Download size={14} /> {busy ? 'Preparing…' : 'Download PDF'}
        </Button>
      </div>
    </Modal>
  );
}
