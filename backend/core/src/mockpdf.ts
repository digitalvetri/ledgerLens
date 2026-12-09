/**
 * Mock PDFs for the offline extractors, tests and seed scripts. The JSON payload is stored in the PDF Info dictionary
 * (`/Subject`, mirrored into `/Keywords`), the visible page carries a few human-readable lines.
 */

/** Fixed so the same payload always yields the same bytes (pdfkit otherwise stamps the current time). */
const FIXED_DATE = new Date('2026-01-01T00:00:00Z');

/** JSON with every non-ASCII character escaped (\uXXXX), so the PDF string stays plain ASCII. */
function asciiJson(payload: object): string {
  return JSON.stringify(payload).replace(/[\u007f-￿]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

/** Visible text must be WinAnsi for the standard fonts: map ₹ to "Rs." and drop anything else outside Latin-1. */
function winAnsi(s: string): string {
  return s.replace(/₹\s?/g, 'Rs. ').replace(/[^ -ÿ\n]/g, '?');
}

export async function writeMockPdf(payload: object, opts: { title?: string; lines?: string[] } = {}): Promise<Buffer> {
  const json = asciiJson(payload);
  // Lazy: keeps pdfkit out of anything that only reads mock PDFs (the web app imports the extractor via core).
  const { default: PDFDocument } = await import('pdfkit');
  const doc = new PDFDocument({
    size: 'A4',
    margin: 48,
    info: {
      Title: opts.title ?? 'LedgerLens mock document',
      Subject: json,
      Keywords: json,
      Producer: 'LedgerLens mockpdf',
      Creator: 'LedgerLens mockpdf',
      CreationDate: FIXED_DATE,
      ModDate: FIXED_DATE,
    },
  });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<void>((resolve, reject) => {
    doc.on('end', () => resolve());
    doc.on('error', reject);
  });
  if (opts.title) doc.fontSize(16).text(winAnsi(opts.title)).moveDown();
  doc.fontSize(11);
  for (const line of opts.lines ?? []) doc.text(winAnsi(line));
  doc.end();
  await done;
  return Buffer.concat(chunks);
}

/** Parses a PDF literal string starting at `start` (the "(") → raw bytes, or null if unterminated. */
function parseLiteral(s: string, start: number): number[] | null {
  const out: number[] = [];
  let depth = 0;
  for (let i = start; i < s.length; i++) {
    const c = s[i]!;
    if (c === '\\') {
      const n = s[++i];
      if (n === undefined) return null;
      const simple: Record<string, number> = { n: 10, r: 13, t: 9, b: 8, f: 12, '(': 40, ')': 41, '\\': 92 };
      if (n in simple) out.push(simple[n]!);
      else if (/[0-7]/.test(n)) {
        let oct = n;
        while (oct.length < 3 && /[0-7]/.test(s[i + 1] ?? '')) oct += s[++i];
        out.push(parseInt(oct, 8) & 0xff);
      } else if (n === '\r') {
        if (s[i + 1] === '\n') i++; // line continuation
      } else if (n !== '\n') out.push(n.charCodeAt(0) & 0xff); // unknown escape: the backslash is ignored
      continue;
    }
    if (c === '(') {
      if (depth++ === 0) continue;
    } else if (c === ')') {
      if (--depth === 0) return out;
    }
    out.push(c.charCodeAt(0) & 0xff);
  }
  return null;
}

/** Parses a PDF hex string starting at `start` (the "<") → bytes. */
function parseHex(s: string, start: number): number[] | null {
  const end = s.indexOf('>', start);
  if (end < 0) return null;
  let hex = s.slice(start + 1, end).replace(/\s+/g, '');
  if (!/^[0-9a-f]*$/i.test(hex)) return null;
  if (hex.length % 2) hex += '0';
  const out: number[] = [];
  for (let i = 0; i < hex.length; i += 2) out.push(parseInt(hex.slice(i, i + 2), 16));
  return out;
}

/** PDF text string bytes → JS string (UTF-16BE with BOM, UTF-8 with BOM, else PDFDocEncoding ≈ Latin-1). */
function decodeTextString(bytes: number[]): string {
  const b = Buffer.from(bytes);
  if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) {
    const le = Buffer.alloc(b.length - 2);
    for (let i = 2; i + 1 < b.length; i += 2) {
      le[i - 2] = b[i + 1]!;
      le[i - 1] = b[i]!;
    }
    return le.toString('utf16le');
  }
  if (b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return b.subarray(3).toString('utf8');
  return b.toString('latin1');
}

/** Value of the string at `pos` (after skipping whitespace): literal, hex, or an indirect reference `N G R`. */
function stringAt(s: string, pos: number, depth = 0): string | null {
  while (/\s/.test(s[pos] ?? '')) pos++;
  const c = s[pos];
  if (c === '(') {
    const bytes = parseLiteral(s, pos);
    return bytes ? decodeTextString(bytes) : null;
  }
  if (c === '<' && s[pos + 1] !== '<') {
    const bytes = parseHex(s, pos);
    return bytes ? decodeTextString(bytes) : null;
  }
  const ref = /^(\d+)\s+(\d+)\s+R\b/.exec(s.slice(pos, pos + 32));
  if (ref && depth < 2) {
    const obj = new RegExp(`(?:^|[\\s>])${ref[1]}\\s+${ref[2]}\\s+obj\\b`).exec(s);
    if (obj) return stringAt(s, obj.index + obj[0].length, depth + 1);
  }
  return null;
}

/**
 * Reads the mock payload written by `writeMockPdf`: the first `/Subject` or `/Keywords` Info string that looks like
 * JSON (starts with "{"). Handles literal strings with escapes, hex strings, UTF-16BE text strings and indirect
 * references. Returns null for PDFs without such a string (e.g. a real invoice). Uncompressed Info dictionaries
 * only — object streams are not inflated.
 */
export function readMockPdfText(buf: Buffer): string | null {
  if (buf.length < 5 || buf.toString('latin1', 0, 5) !== '%PDF-') return null;
  const s = buf.toString('latin1');
  for (const key of ['Subject', 'Keywords']) {
    const re = new RegExp(`/${key}(?![A-Za-z0-9])`, 'g');
    for (const m of s.matchAll(re)) {
      const v = stringAt(s, m.index + m[0].length);
      if (v != null && v.trim().startsWith('{')) return v.trim();
    }
  }
  return null;
}
