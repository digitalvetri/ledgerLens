import type JSZip from 'jszip';

export type ZipEntryRead = { body: Buffer } | { tooBig: true } | { damaged: true };

/**
 * Reads one file out of a ZIP, stopping as soon as it passes `limit` bytes: a ZIP bomb (a small ZIP that unpacks to
 * gigabytes) is never unpacked whole into memory. A file whose packed data is broken is `damaged`, not an error.
 */
export async function readZipEntry(f: JSZip.JSZipObject, limit: number): Promise<ZipEntryRead> {
  // The size the ZIP says the file has: checked first, so an honest giant is refused without unpacking anything.
  const said = (f as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize;
  if (typeof said === 'number' && said > limit) return { tooBig: true };
  return new Promise((resolve) => {
    const parts: Buffer[] = [];
    let n = 0;
    let settled = false;
    const end = (r: ZipEntryRead) => {
      if (settled) return;
      settled = true;
      resolve(r);
    };
    const s = f.nodeStream('nodebuffer');
    s.on('data', (b: Buffer) => {
      if (settled) return;
      n += b.length;
      // The size in the ZIP can lie: the bytes actually unpacked are counted too.
      if (n > limit) {
        s.pause();
        end({ tooBig: true });
        return;
      }
      parts.push(b);
    });
    s.on('end', () => end({ body: Buffer.concat(parts) }));
    s.on('error', () => end({ damaged: true }));
  });
}
