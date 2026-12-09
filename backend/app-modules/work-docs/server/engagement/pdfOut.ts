/**
 * The PDF writers (pdf.ts, wordPdf.ts) are written against Express's `res`: they set headers and `doc.pipe(res)`.
 * `renderPdf` hands them a Writable that collects the bytes instead, so the router can answer with a Buffer.
 */
import { Writable } from 'node:stream';

export interface PdfOut extends Writable {
  setHeader(name: string, value: string): void;
}

export function renderPdf(draw: (out: PdfOut) => void): Promise<{ body: Buffer; headers: Record<string, string> }> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const headers: Record<string, string> = {};
    const out = new Writable({
      write(chunk, _enc, cb) {
        chunks.push(Buffer.from(chunk));
        cb();
      },
    }) as PdfOut;
    out.setHeader = (name, value) => {
      headers[name] = value;
    };
    out.on('finish', () => resolve({ body: Buffer.concat(chunks), headers }));
    out.on('error', reject);
    try {
      draw(out);
    } catch (e) {
      reject(e);
    }
  });
}
