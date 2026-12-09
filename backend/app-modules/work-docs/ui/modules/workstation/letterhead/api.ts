import { useQuery } from '@tanstack/react-query';
import { api } from '../../../services/api';
import { DEFAULT_COMPANY, type CompanyInfo } from '../quotations/document';

/**
 * The firm's letterhead (Document formats → Letterhead). Printed at the top of every quotation, engagement letter
 * and statutory document whose "Letterhead" switch is on. Created on first read as a demo.
 */
export interface Letterhead {
  firm_name: string;
  tagline: string;
  address_line1: string;
  address_line2: string;
  city: string;
  state: string;
  pin: string;
  phone: string;
  email: string;
  website: string;
  gstin: string;
  pan: string;
  has_logo: boolean;
  logo_url: string | null;
  updated_at: string;
}

export type LetterheadInput = Omit<Letterhead, 'has_logo' | 'logo_url' | 'updated_at'>;

export const LOGO_MAX_BYTES = 500 * 1024;

const base = '/api/letterhead';

export const letterheadApi = {
  get: () => api.get<Letterhead>(base),
  update: (b: LetterheadInput) => api.put<Letterhead>(base, b),
  uploadLogo: (dataUrl: string) => api.post<Letterhead>(`${base}/logo`, { data_url: dataUrl }),
  removeLogo: () => api.delete<Letterhead>(`${base}/logo`),
};

export const LETTERHEAD_KEY = ['letterhead'] as const;

/** The firm letterhead, shared by every builder and preview (one request per page load). */
export function useFirmLetterhead() {
  return useQuery({ queryKey: LETTERHEAD_KEY, queryFn: letterheadApi.get, staleTime: 60_000 });
}

/** The letterhead in the documents' "company" vocabulary — what a new quotation or letter starts from. */
export function companyFromLetterhead(lh: Letterhead | null | undefined): CompanyInfo {
  if (!lh) return { ...DEFAULT_COMPANY };
  return {
    name: lh.firm_name,
    tagline: lh.tagline,
    addressLine1: lh.address_line1,
    addressLine2: lh.address_line2,
    city: lh.city,
    state: lh.state,
    pin: lh.pin,
    email: lh.email,
    phone: lh.phone,
    gstin: lh.gstin,
    pan: lh.pan,
    website: lh.website,
    logo: '',
  };
}

/** A saved document's letterhead: its own snapshot when it has one, else the firm's current letterhead. */
export function companyOf(snapshot: Partial<CompanyInfo> | null | undefined, lh: Letterhead | null | undefined): CompanyInfo {
  return snapshot ? { ...DEFAULT_COMPANY, ...snapshot } : companyFromLetterhead(lh);
}

/** The logo a document prints: its own URL if it set one, else the firm letterhead's logo. */
export function logoOf(company: Pick<CompanyInfo, 'logo'>, lh: Letterhead | null | undefined): string {
  return company.logo || lh?.logo_url || '';
}

/**
 * The letterhead's lines under the firm's name, top to bottom — the statutory documents print exactly these
 * (the server's PDF and .docx use the same rule: server/letterhead/service.ts letterheadLines).
 */
export function letterheadLines(c: CompanyInfo): string[] {
  const t = (v: string | undefined) => (v ?? '').trim();
  const cityLine = ([t(c.city), t(c.state)].filter(Boolean).join(', ') + (t(c.pin) ? ` – ${t(c.pin)}` : '')).replace(/^ – /, '');
  const contact = [t(c.phone) ? `Phone – ${t(c.phone)}` : '', t(c.email) ? `Mail – ${t(c.email)}` : '', t(c.website)].filter(Boolean).join('  ·  ');
  const tax = [t(c.gstin) ? `GSTIN – ${t(c.gstin)}` : '', t(c.pan) ? `PAN – ${t(c.pan)}` : ''].filter(Boolean).join('  ·  ');
  return [t(c.tagline), [t(c.addressLine1), t(c.addressLine2)].filter(Boolean).join(', '), cityLine, contact, tax]
    .map((l) => l.trim())
    .filter(Boolean);
}
