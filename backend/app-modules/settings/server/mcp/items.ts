import { createHash } from 'node:crypto';
import ExcelJS from 'exceljs';

export type Row = Record<string, unknown>;
export interface PulledFile { name: string; mime: string | null; body: Buffer }
export interface Pulled { files: PulledFile[]; rows: Row[]; notes: string[] }

const isObj = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v);
/** Keys that only describe the answer (paging, status), never the data itself. */
const ENVELOPE = /^(ok|success|status|code|message|error|errors|total|total_?(count|pages|records)|count|page|page_?(no|number|size|count)|per_?page|limit|offset|skip|has_?(more|next|next_page)|next|next_?(page|cursor|page_token)|previous|prev|cursor|meta|pagination|links|timestamp|request_?id)$/i;

/** The records in an answer: a list, a list inside its wrapper ("data", "invoices"…), or one record on its own. */
export function rowsOf(v: unknown, depth = 0): Row[] {
  if (Array.isArray(v)) return v.filter(isObj);
  if (!isObj(v) || depth > 4) return [];
  const own = Object.entries(v).filter(([k]) => !ENVELOPE.test(k));
  // Wrapper: nothing but lists / inner objects beside the paging words. One bill with its items list is a record.
  if (own.length && own.every(([, x]) => x === null || typeof x === 'object')) {
    const lists = own.filter(([, x]) => Array.isArray(x) && x.some(isObj));
    if (lists.length) return lists.flatMap(([, x]) => rowsOf(x, depth + 1));
    if (own.length === 1) return rowsOf(own[0]![1], depth + 1);
    if (own.every(([, x]) => x === null || (Array.isArray(x) && !x.length))) return [];
  }
  return own.length ? [v] : [];
}

const say = (v: unknown): string => (isObj(v) ? Object.entries(v).filter(([, x]) => x !== null && x !== '').map(([k, x]) => `${k}: ${say(x)}`).join(', ') : Array.isArray(v) ? v.map(say).join('; ') : String(v ?? ''));

/** One record as flat columns: party.name, party.gstin…; a list inside it becomes readable text. */
export function flat(r: Row, prefix = '', depth = 0): Row {
  const out: Row = {};
  for (const [k, v] of Object.entries(r)) {
    const key = prefix ? `${prefix} ${k}` : k;
    if (isObj(v) && depth < 3) Object.assign(out, flat(v, key, depth + 1));
    else out[key] = v !== null && typeof v === 'object' ? say(v) : v;
  }
  return out;
}

const stable = (v: unknown): string =>
  Array.isArray(v) ? `[${v.map(stable).join(',')}]` : isObj(v) ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}` : (JSON.stringify(v) ?? 'null');
export const rowHash = (r: Row) => createHash('sha256').update(`row:${stable(r)}`).digest('hex');
export const fileHash = (b: Buffer) => createHash('sha256').update(b).digest('hex');

const heading = (k: string) => {
  const s = k.replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/[_\-.]+/g, ' ').replace(/\s+/g, ' ').trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
};

/** A date with a time ("2026-11-05T18:30:00Z") as the plain Indian date it stands for: registers are read by date. */
function plainDate(s: string): string {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s)) return s;
  if (!/(Z|[+-]\d{2}:?\d{2})$/.test(s)) return s.slice(0, 10);
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? s : d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

/** Records as one Excel sheet, headings on the first line, ready to be read like any register. */
export async function rowsToExcel(rows: Row[]): Promise<Buffer> {
  const all = rows.map((r) => flat(r));
  const cols = [...new Set(all.flatMap((r) => Object.keys(r)))];
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Data');
  ws.addRow(cols.map(heading)).font = { bold: true };
  for (const r of all) ws.addRow(cols.map((c) => (typeof r[c] === 'string' ? plainDate(r[c] as string).slice(0, 32_000) : typeof r[c] === 'boolean' ? (r[c] ? 'Yes' : 'No') : (r[c] ?? null))) as ExcelJS.CellValue[]);
  ws.columns.forEach((c) => (c.width = 18));
  return Buffer.from(await wb.xlsx.writeBuffer());
}

const EXT: Record<string, string> = {
  'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'text/csv': 'csv', 'text/plain': 'txt',
  'application/xml': 'xml', 'text/xml': 'xml', 'application/zip': 'zip', 'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
};
/** A safe file name with the right ending, from what the project called it. */
export function fileNameFor(given: string | null | undefined, mime: string | null, fallback: string): string {
  let last = (given ?? '').split(/[?#]/)[0]!.split(/[\\/]/).filter(Boolean).pop() ?? '';
  try {
    last = decodeURIComponent(last);
  } catch {
    /* keep it as sent */
  }
  // eslint-disable-next-line no-control-regex
  const base = last.replace(/[\u0000-\u001f<>:"/\\|?*]+/g, ' ').trim().slice(-150) || fallback;
  const ext = mime ? EXT[mime.split(';')[0]!.trim().toLowerCase()] : undefined;
  return /\.[a-z\d]{2,5}$/i.test(base) || !ext ? base : `${base}.${ext}`;
}

type Content = { type: string; text?: string; data?: string; mimeType?: string; name?: string; uri?: string; resource?: { uri?: string; mimeType?: string; text?: string; blob?: string } };

function takeText(out: Pulled, text: string, mime: string | null, name: string | null) {
  const t = text.trim();
  if (!t) return;
  if (/^[[{]/.test(t)) {
    try {
      out.rows.push(...rowsOf(JSON.parse(t)));
      return;
    } catch {
      /* not JSON after all */
    }
  }
  // Text with a name or a file type is a file (CSV, XML…); a bare sentence is only the project's answer to show.
  if (name || (mime && mime !== 'text/plain')) out.files.push({ name: fileNameFor(name, mime ?? 'text/plain', 'file'), mime, body: Buffer.from(text, 'utf8') });
  else out.notes.push(t.slice(0, 300));
}

/** One resource as the project sent it. */
export function takeResource(out: Pulled, r: { uri?: string; mimeType?: string; text?: string; blob?: string }, name?: string | null) {
  const given = name && /\.[a-z\d]{2,5}$/i.test(name) ? name : (r.uri ?? name ?? null);
  if (typeof r.blob === 'string') out.files.push({ name: fileNameFor(given, r.mimeType ?? null, 'file'), mime: r.mimeType ?? null, body: Buffer.from(r.blob, 'base64') });
  else if (typeof r.text === 'string') takeText(out, r.text, r.mimeType ?? null, given);
}

/** Sorts a tool's answer into files and records; returns the links to files that still have to be read. */
export function takeToolResult(out: Pulled, res: { content?: unknown; structuredContent?: unknown }, label: string): { uri: string; name: string | null }[] {
  const links: { uri: string; name: string | null }[] = [];
  const structured = res.structuredContent === undefined ? [] : rowsOf(res.structuredContent);
  out.rows.push(...structured);
  for (const c of (Array.isArray(res.content) ? res.content : []) as Content[]) {
    if (c.type === 'image' && c.data) out.files.push({ name: fileNameFor(c.name, c.mimeType ?? 'image/png', `${label} ${out.files.length + 1}`), mime: c.mimeType ?? 'image/png', body: Buffer.from(c.data, 'base64') });
    else if (c.type === 'resource' && c.resource) takeResource(out, c.resource);
    else if (c.type === 'resource_link' && c.uri) links.push({ uri: c.uri, name: c.name ?? null });
    // The text beside structured data repeats it.
    else if (c.type === 'text' && c.text && !structured.length) takeText(out, c.text, null, null);
  }
  return links;
}
