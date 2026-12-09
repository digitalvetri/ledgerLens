/**
 * The firm's letterhead (wd_letterheads, one row per firm). Every quotation, engagement letter and statutory
 * document prints it at the top unless its own "Letterhead" switch is off.
 *
 * First read creates a DEMO letterhead: "ABC Accounting Solutions" (GSTIN from LedgerLens `firms`), every other line a
 * clearly-marked placeholder, no logo — so a new firm sees where its details go before it fills them in.
 * Runs on the request's firm-scoped transaction (RLS), like the rest of Document formats.
 */
import { and, eq, firms, wdLetterheads } from '@ledgerlens/db';
import { ApiError } from '../../../data-entry/server/lib/http';
import { rawTx } from '../../../data-entry/server/lib/prisma';

export type LetterheadRow = typeof wdLetterheads.$inferSelect;

/** Logo limits: PNG or JPEG, at most 500 KB. */
export const LOGO_MAX_BYTES = 500 * 1024;

/** The demo letterhead's name, until the firm writes its own. */
export const DEMO_FIRM_NAME = 'ABC Accounting Solutions';

export const DEMO_LINES = {
  tagline: 'Your tagline',
  addressLine1: 'Your address line 1',
  addressLine2: 'Your address line 2',
  city: 'Your city',
  state: 'Your state',
  pin: '000000',
  phone: '+91 00000 00000',
  email: 'you@yourfirm.com',
  website: 'www.yourfirm.com',
  pan: '',
} as const;

export type LetterheadText = Record<
  'firmName' | 'tagline' | 'addressLine1' | 'addressLine2' | 'city' | 'state' | 'pin' | 'phone' | 'email' | 'website' | 'gstin' | 'pan',
  string
>;

/** The firm's letterhead, created as the demo on first read. */
export async function getLetterhead(firmId: string): Promise<LetterheadRow> {
  const tx = rawTx();
  const [row] = await tx.select().from(wdLetterheads).where(eq(wdLetterheads.firmId, firmId));
  if (row) return row;
  const [firm] = await tx.select({ name: firms.name, gstin: firms.gstin }).from(firms).where(eq(firms.id, firmId));
  await tx
    .insert(wdLetterheads)
    .values({ firmId, firmName: 'ABC Accounting Solutions', gstin: firm?.gstin?.trim() ?? '', ...DEMO_LINES })
    .onConflictDoNothing();
  const [created] = await tx.select().from(wdLetterheads).where(eq(wdLetterheads.firmId, firmId));
  if (!created) throw ApiError.notFound('Letterhead not found.');
  return created;
}

export async function updateLetterhead(firmId: string, userId: string, input: LetterheadText): Promise<LetterheadRow> {
  await getLetterhead(firmId);
  const [row] = await rawTx()
    .update(wdLetterheads)
    .set({ ...input, updatedAt: new Date(), updatedBy: userId })
    .where(eq(wdLetterheads.firmId, firmId))
    .returning();
  return row!;
}

/** PNG / JPEG by their magic bytes — the declared type is not trusted. */
export function sniffImage(b: Buffer): 'image/png' | 'image/jpeg' | null {
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  return null;
}

/** `data:image/png;base64,…` → checked bytes, or a 422 the screen can show. */
export function decodeLogo(dataUrl: string): { bytes: Buffer; mime: string } {
  const m = /^data:image\/(png|jpe?g);base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl.trim());
  if (!m) throw ApiError.unprocessable('unsupported_file', 'Upload a PNG or JPG image.');
  const bytes = Buffer.from(m[2]!.replace(/\s/g, ''), 'base64');
  if (bytes.length > LOGO_MAX_BYTES) throw ApiError.unprocessable('too_large', 'The logo is larger than 500 KB. Use a smaller image.');
  const mime = sniffImage(bytes);
  if (!mime) throw ApiError.unprocessable('unsupported_file', 'Upload a PNG or JPG image.');
  return { bytes, mime };
}

export async function setLogo(firmId: string, userId: string, logo: { bytes: Buffer; mime: string } | null): Promise<LetterheadRow> {
  await getLetterhead(firmId);
  const [row] = await rawTx()
    .update(wdLetterheads)
    .set({ logo: logo?.bytes ?? null, logoMime: logo?.mime ?? null, updatedAt: new Date(), updatedBy: userId })
    .where(and(eq(wdLetterheads.firmId, firmId)))
    .returning();
  return row!;
}

export const LOGO_PATH = '/api/work-docs/letterhead/logo';

export function letterheadToApi(r: LetterheadRow) {
  const v = r.updatedAt instanceof Date ? r.updatedAt.getTime() : Date.parse(String(r.updatedAt));
  return {
    firm_name: r.firmName,
    tagline: r.tagline,
    address_line1: r.addressLine1,
    address_line2: r.addressLine2,
    city: r.city,
    state: r.state,
    pin: r.pin,
    phone: r.phone,
    email: r.email,
    website: r.website,
    gstin: r.gstin,
    pan: r.pan,
    has_logo: Boolean(r.logo && r.logo.length),
    logo_url: r.logo && r.logo.length ? `${LOGO_PATH}?v=${v}` : null,
    updated_at: r.updatedAt,
  };
}

/** The letterhead in the documents' own "company" vocabulary (CompanyInfo), for the PDF / DOCX writers. */
export interface FirmLetterhead {
  company: Record<string, string>;
  logo: Buffer | null;
}

export function firmLetterheadOf(r: LetterheadRow): FirmLetterhead {
  return {
    company: {
      name: r.firmName, tagline: r.tagline, addressLine1: r.addressLine1, addressLine2: r.addressLine2, city: r.city,
      state: r.state, pin: r.pin, email: r.email, phone: r.phone, gstin: r.gstin, pan: r.pan, website: r.website, logo: '',
    },
    logo: r.logo && r.logo.length ? Buffer.from(r.logo) : null,
  };
}

export async function loadFirmLetterhead(firmId: string): Promise<FirmLetterhead> {
  return firmLetterheadOf(await getLetterhead(firmId));
}

/** A document's letterhead switch: absent = on (layout_config.letterhead === false turns it off). */
export function letterheadOn(layoutConfig: unknown): boolean {
  return (layoutConfig as { letterhead?: unknown } | null)?.letterhead !== false;
}

/**
 * The letterhead's printed lines under the firm's name, top to bottom — shared by the statutory PDF and DOCX so
 * both print the same thing (the browser: docs/model.ts firmLetterheadLines).
 */
export function letterheadLines(c: Record<string, string>): string[] {
  const t = (k: string) => (c[k] ?? '').trim();
  const cityLine = [t('city'), t('state')].filter(Boolean).join(', ') + (t('pin') ? ` – ${t('pin')}` : '');
  const contact = [t('phone') ? `Phone – ${t('phone')}` : '', t('email') ? `Mail – ${t('email')}` : '', t('website')].filter(Boolean).join('  ·  ');
  const tax = [t('gstin') ? `GSTIN – ${t('gstin')}` : '', t('pan') ? `PAN – ${t('pan')}` : ''].filter(Boolean).join('  ·  ');
  return [t('tagline'), [t('addressLine1'), t('addressLine2')].filter(Boolean).join(', '), cityLine.replace(/^ – /, ''), contact, tax]
    .map((l) => l.trim())
    .filter(Boolean);
}

/** Pixel size of a PNG / JPEG (for the .docx, which needs the box up front). Null when it cannot be read. */
export function imageSize(b: Buffer): { width: number; height: number; type: 'png' | 'jpg' } | null {
  const mime = sniffImage(b);
  if (mime === 'image/png' && b.length >= 24) {
    const width = b.readUInt32BE(16);
    const height = b.readUInt32BE(20);
    return width && height ? { width, height, type: 'png' } : null;
  }
  if (mime === 'image/jpeg') {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const marker = b[i + 1]!;
      const len = b.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        const height = b.readUInt16BE(i + 5);
        const width = b.readUInt16BE(i + 7);
        return width && height ? { width, height, type: 'jpg' } : null;
      }
      i += 2 + len;
    }
  }
  return null;
}
