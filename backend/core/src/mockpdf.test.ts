import { describe, expect, it } from 'vitest';
import { readMockPdfText, writeMockPdf } from './mockpdf';

const pdfWithInfo = (infoDict: string, extraObjs = '') =>
  Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n${extraObjs}9 0 obj\n${infoDict}\nendobj\ntrailer\n<< /Info 9 0 R >>\n%%EOF\n`, 'latin1');

describe('mockpdf', () => {
  it('round-trips a payload (incl. non-ASCII, parens, backslashes) through pdfkit', async () => {
    const payload = { document_type: 'bill', bill: { merchant_name: 'Café (Main) \\ Branch', total_amount: '₹1,180.00' } };
    const pdf = await writeMockPdf(payload, { title: 'Tax Invoice', lines: ['Grand Total ₹1,180.00'] });
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(JSON.parse(readMockPdfText(pdf)!)).toEqual(payload);
  });
  it('is deterministic for the same payload', async () => {
    const a = await writeMockPdf({ x: 1 }, { lines: ['a'] });
    const b = await writeMockPdf({ x: 1 }, { lines: ['a'] });
    expect(a.equals(b)).toBe(true);
  });
  it('reads a direct literal /Subject with escapes and octal codes', () => {
    const pdf = pdfWithInfo('<< /Subject ({"a":"x\\(y\\)\\\\z\\101"}) >>');
    expect(readMockPdfText(pdf)).toBe('{"a":"x(y)\\zA"}');
  });
  it('reads balanced unescaped parens inside a literal string', () => {
    expect(readMockPdfText(pdfWithInfo('<< /Subject ({"a":"(b)"}) >>'))).toBe('{"a":"(b)"}');
  });
  it('reads a hex /Keywords string (UTF-16BE with BOM)', () => {
    const utf16 = Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from('{"k":"₹"}', 'utf16le').swap16()]);
    expect(readMockPdfText(pdfWithInfo(`<< /Keywords <${utf16.toString('hex')}> >>`))).toBe('{"k":"₹"}');
  });
  it('follows an indirect reference', () => {
    expect(readMockPdfText(pdfWithInfo('<< /Subject 12 0 R >>', '12 0 obj\n({"r":1})\nendobj\n'))).toBe('{"r":1}');
  });
  it('falls back to /Keywords when /Subject is not JSON', () => {
    expect(readMockPdfText(pdfWithInfo('<< /Subject (Invoice 42) /Keywords ({"k":2}) >>'))).toBe('{"k":2}');
  });
  it('returns null for PDFs without a JSON payload and for non-PDFs', async () => {
    expect(readMockPdfText(pdfWithInfo('<< /Subject (Invoice 42) >>'))).toBeNull();
    expect(readMockPdfText(Buffer.from('not a pdf'))).toBeNull();
  });
});
