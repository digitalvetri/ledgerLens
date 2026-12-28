'use client';
import * as React from 'react';
import { FileText, Image as ImageIcon, MessageSquare, Paperclip, Trash2, Upload } from 'lucide-react';
import { Button, Card, Input, PageHeader, Textarea, useToast } from '@ledgerlens/ui';
import { api } from '../../shared/ui/fetch';
import { ClearAll } from './clear-all';
import { RecentSends } from './recent-sends';

type Picked = { key: string; file: File; caption: string };

const size = (b: number) => (b > 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

/** Upload is allowed only when there is at least one file and every file has a caption. */
export const canUpload = (files: { caption: string }[]) => files.length > 0 && files.every((f) => f.caption.trim().length > 0);

/**
 * User login · Send: any file (photos, PDF, Excel, CSV, ZIP, Word…), each with its own caption — the caption is
 * required, just like telling your accountant what the paper is. Or type a message.
 */
export function OwnerSend() {
  const toast = useToast();
  const input = React.useRef<HTMLInputElement>(null);
  const [files, setFiles] = React.useState<Picked[]>([]);
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);
  const [msg, setMsg] = React.useState('');
  const [sending, setSending] = React.useState(false);
  const [refresh, setRefresh] = React.useState(0);
  const [count, setCount] = React.useState(0);
  const missing = files.filter((f) => !f.caption.trim()).length;

  const add = (list: FileList | null) => {
    if (!list?.length) return;
    setErr(null);
    setFiles((cur) => [...cur, ...Array.from(list).map((file) => ({ key: `${file.name}-${file.size}-${Math.random().toString(36).slice(2)}`, file, caption: '' }))].slice(0, 30));
  };

  const upload = async () => {
    if (!canUpload(files)) {
      setErr('Write a caption for every file before uploading.');
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const fd = new FormData();
      for (const f of files) {
        fd.append('files', f.file);
        fd.append('captions', f.caption.trim());
      }
      await api('/api/my/upload', { method: 'POST', body: fd });
      toast({ text: files.length === 1 ? 'Sent. It will be read in a moment.' : `${files.length} files sent. They will be read in a moment.` });
      setFiles([]);
      setRefresh((n) => n + 1);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const sendMessage = async () => {
    if (!msg.trim()) return;
    setSending(true);
    try {
      await api('/api/my/message', { json: { text: msg } });
      toast({ text: 'Message sent' });
      setMsg('');
      setRefresh((n) => n + 1);
    } catch (e) {
      toast({ text: (e as Error).message, tone: 'bad' });
    } finally {
      setSending(false);
    }
  };

  return (
    <>
      <PageHeader title="Send" meta="Bills, payment screenshots, bank statements, sales or purchase lists — any file. Add a short caption to each." />
      <div className="grid gap-5 lg:grid-cols-[1fr_340px]">
        <Card className="p-5">
          <div
            className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-[var(--radius)] border-2 border-dashed border-line-strong bg-surface-2 px-4 py-8 text-center hover:border-gold"
            onClick={() => input.current?.click()}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              add(e.dataTransfer.files);
            }}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ' ? input.current?.click() : null)}
          >
            <Paperclip size={22} className="text-gold-ink" />
            <p className="text-sm font-medium">Choose files or drop them here</p>
            <p className="text-[12px] text-text-3">Photos, PDF, Excel, CSV, ZIP, Word… up to 30 at a time</p>
          </div>
          <input
            ref={input}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              add(e.target.files);
              e.target.value = '';
            }}
          />
          {files.length ? (
            <ul className="mt-4 flex flex-col gap-3">
              {files.map((f, i) => (
                <li key={f.key} className="rounded-[var(--radius)] border border-line p-3">
                  <div className="flex items-center gap-2 text-sm">
                    {f.file.type.startsWith('image/') ? <ImageIcon size={16} className="text-text-3" /> : <FileText size={16} className="text-text-3" />}
                    <span className="min-w-0 flex-1 truncate">{f.file.name}</span>
                    <span className="num text-[12px] text-text-3">{size(f.file.size)}</span>
                    <button type="button" aria-label={`Remove ${f.file.name}`} className="rounded p-1 text-text-3 hover:bg-surface-2 hover:text-bad" onClick={() => setFiles((cur) => cur.filter((x) => x.key !== f.key))}>
                      <Trash2 size={16} />
                    </button>
                  </div>
                  <Input
                    aria-label={`Caption for ${f.file.name}`}
                    className={`mt-2 ${!f.caption.trim() ? 'border-warn' : ''}`}
                    placeholder="Caption (required) — e.g. Rent paid to Ravi 5000"
                    value={f.caption}
                    maxLength={1000}
                    autoFocus={i === files.length - 1}
                    onChange={(e) => setFiles((cur) => cur.map((x) => (x.key === f.key ? { ...x, caption: e.target.value } : x)))}
                  />
                </li>
              ))}
            </ul>
          ) : null}
          {err ? <p role="alert" className="mt-3 text-sm text-bad">{err}</p> : null}
          <div className="mt-4 flex flex-wrap items-center justify-end gap-3">
            {files.length && missing ? <span className="text-[13px] text-warn">{missing === 1 ? '1 file needs a caption' : `${missing} files need a caption`}</span> : null}
            <Button variant="primary" disabled={!canUpload(files) || busy} loading={busy} onClick={upload}>
              <Upload size={16} /> Upload{files.length ? ` (${files.length})` : ''}
            </Button>
          </div>
        </Card>
        <Card className="flex flex-col p-5">
          <h2 className="flex items-center gap-2 text-base font-semibold"><MessageSquare size={18} className="text-gold-ink" /> Type a message</h2>
          <p className="mt-1 text-[13px] text-text-3">No paper? Just write what happened.</p>
          <Textarea
            aria-label="Message"
            className="mt-3 min-h-28"
            placeholder="e.g. Paid Ravi 5000 cash for rent"
            value={msg}
            maxLength={2000}
            onChange={(e) => setMsg(e.target.value)}
          />
          <div className="mt-3 flex justify-end">
            <Button variant="primary" disabled={!msg.trim() || sending} loading={sending} onClick={sendMessage}>Send message</Button>
          </div>
        </Card>
      </div>
      <div className="mt-8">
        <div className="mb-3 flex min-h-8 items-center justify-between gap-3">
          <h2 className="text-base font-semibold">What you sent lately</h2>
          <ClearAll count={count} onCleared={() => setRefresh((n) => n + 1)} />
        </div>
        <RecentSends refreshKey={refresh} canDelete all onCount={setCount} />
      </div>
    </>
  );
}
