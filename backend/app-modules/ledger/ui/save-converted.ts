/** Saves files the Book converter made in Book converter → Documents (not the browser's downloads). Throws a readable message. */
export async function saveConverted(tool: 'book-day-book' | 'book-sales' | 'book-purchase', files: { name: string; blob: Blob }[]): Promise<void> {
  const form = new FormData();
  form.append('tool_id', tool);
  for (const f of files) form.append('files', f.blob, f.name);
  const r = await fetch('/api/tool-documents', { method: 'POST', body: form }).catch(() => null);
  if (r?.ok) return;
  const j = (await r?.json().catch(() => null)) as { error?: { message?: string } } | null;
  throw new Error(j?.error?.message ?? 'The file could not be saved. Try again.');
}
