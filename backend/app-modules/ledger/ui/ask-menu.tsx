'use client';
import * as React from 'react';
import { DropdownMenu as M } from 'radix-ui';
import { MessageSquareReply } from 'lucide-react';
import { Button, Dialog, Textarea, useToast } from '@ledgerlens/ui';
import { api } from '../../shared/ui/fetch';

/** "Ask in group" — manual, quoted reply in the original WhatsApp group (§11.4). */
export function AskInGroup({ txnId, presets, disabled, openRef }: { txnId: string; presets: string[]; disabled?: boolean; openRef?: React.RefObject<(() => void) | null> }) {
  const toast = useToast();
  const [open, setOpen] = React.useState(false);
  const [custom, setCustom] = React.useState(false);
  const [text, setText] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => {
    if (openRef) openRef.current = () => setOpen(true);
  }, [openRef]);
  async function send(t: string) {
    setBusy(true);
    try {
      await api(`/api/transactions/${txnId}/ask`, { json: { text: t } });
      toast({ text: 'Reply sent in the group, quoting the screenshot' });
      setCustom(false);
      setText('');
    } catch (e) {
      toast({ text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }
  const item = 'flex min-h-10 cursor-pointer items-center rounded-[var(--radius-sm)] px-3 py-2 text-sm outline-none data-[highlighted]:bg-surface-2';
  return (
    <>
      <M.Root open={open} onOpenChange={setOpen}>
        <M.Trigger asChild>
          <Button variant="secondary" kbd="W" disabled={disabled} loading={busy}>
            <MessageSquareReply size={16} strokeWidth={1.5} /> Ask in group
          </Button>
        </M.Trigger>
        <M.Portal>
          <M.Content align="start" sideOffset={6} className="ll-pop z-50 w-80 rounded-[var(--radius)] border border-line bg-surface p-1.5 shadow-[var(--shadow-overlay)]">
            <M.Label className="micro px-3 py-1.5">Reply quoting the screenshot</M.Label>
            {presets.map((p) => (
              <M.Item key={p} className={item} onSelect={() => void send(p)}>
                {p}
              </M.Item>
            ))}
            <M.Separator className="my-1 h-px bg-line" />
            <M.Item className={item} onSelect={() => setCustom(true)}>Write a custom message…</M.Item>
          </M.Content>
        </M.Portal>
      </M.Root>
      <Dialog
        open={custom}
        onOpenChange={setCustom}
        title="Ask in group"
        description="Sent as a WhatsApp reply to the original screenshot. Limit: 20 replies per group per day."
        footer={
          <>
            <Button variant="ghost" onClick={() => setCustom(false)}>Cancel</Button>
            <Button variant="primary" loading={busy} disabled={text.trim().length < 2} onClick={() => void send(text)}>Send reply</Button>
          </>
        }
      >
        <Textarea aria-label="Message" value={text} onChange={(e) => setText(e.target.value)} autoFocus />
      </Dialog>
    </>
  );
}
