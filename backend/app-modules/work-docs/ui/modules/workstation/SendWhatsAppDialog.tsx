import { useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import { Button } from '../../components/Button';
import { useToast } from '../../components/Toast';
import { Field, Modal, inputClass, textareaClass } from './components';
import { downloadPdf, pdfPathFor, waNumber, waNumberProblem } from './share';
import type { EmailKind } from './SendEmailDialog';

/**
 * "Send on WhatsApp" for a quotation or engagement letter. LedgerLens serves the PDF only to signed-in members,
 * so WhatsApp (wa.me) opens with the covering note typed and the PDF — downloaded here — is attached in the chat.
 */
export function SendWhatsAppDialog({ open, onClose, kind, id, phone, note }: {
  open: boolean;
  onClose: () => void;
  kind: EmailKind;
  id: string;
  /** The client's saved number, as stored. */
  phone: string | null | undefined;
  /** Covering note. */
  note: string;
}) {
  const toast = useToast();
  const [num, setNum] = useState(phone ?? '');
  const [text, setText] = useState(note);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) { setNum(phone ?? ''); setText(note); setError(null); }
  }, [open, phone, note]);

  const download = async () => {
    setBusy(true);
    try {
      await downloadPdf(pdfPathFor(kind, id), `${kind}-${id.slice(0, 8)}.pdf`);
    } catch (e) {
      toast.push('error', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const openWhatsApp = () => {
    const n = waNumber(num);
    const problem = waNumberProblem(n);
    if (problem) { setError(problem); return; }
    setError(null);
    window.open(`https://wa.me/${n}?text=${encodeURIComponent(text.trimEnd())}`, '_blank', 'noopener');
    onClose();
  };

  return (
    <Modal open={open} title="Send on WhatsApp" onClose={onClose} width="w-[560px]" footer={
      <div className="flex flex-wrap justify-end gap-2">
        <Button size="sm" onClick={onClose}>Cancel</Button>
        <Button size="sm" variant="primary" onClick={openWhatsApp}>Open WhatsApp</Button>
      </div>
    }>
      <div className="p-4 space-y-3">
        <p className="text-12 text-neutral-500">WhatsApp opens with the message below. Download the PDF first and attach it in the chat, then press send.</p>
        {error ? <div className="border-l-2 border-red pl-3 text-13 text-red">{error}</div> : null}
        <Field label="WhatsApp number" hint="From the client's record; change it if their WhatsApp number is different. Other countries: start with + and the country code.">
          <input className={inputClass} value={num} inputMode="tel" onChange={(e) => setNum(e.target.value)} placeholder="98765 43210" autoFocus />
        </Field>
        <Field label="Message">
          <textarea className={`${textareaClass} min-h-[120px]`} value={text} onChange={(e) => setText(e.target.value)} />
        </Field>
        <Button size="sm" onClick={download} disabled={busy}>
          <Download size={14} /> {busy ? 'Preparing…' : 'Download PDF'}
        </Button>
      </div>
    </Modal>
  );
}
