'use client';
import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Button, Dialog, Textarea, useToast } from '@ledgerlens/ui';
import { MessageSquareText } from 'lucide-react';
import { api } from '../../shared/ui/fetch';

/** Type what happened for this client, with no file — read exactly like the same words sent in its WhatsApp group. */
export function SendMessage({ clientId, sentNote = 'Message sent — reading now' }: { clientId: string; sentNote?: string }) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = React.useState(false);
  const [text, setText] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  async function send() {
    setBusy(true);
    try {
      await api('/api/captures/message', { json: { clientId, text } });
      toast({ text: sentNote });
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
