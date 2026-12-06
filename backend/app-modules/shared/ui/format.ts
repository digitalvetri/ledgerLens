import { holdKind } from '@ledgerlens/core/validate';
import { formatInr } from '@ledgerlens/core/money';

export const PROVIDERS = { gpay: 'GPay', phonepe: 'PhonePe', paytm: 'Paytm', bhim: 'BHIM', bank_app: 'Bank app', other: 'Other' } as const;
export const REVIEW_LABEL: Record<string, string> = { auto_approved: 'Auto-approved', needs_review: 'Review', approved: 'Approved', rejected: 'Rejected', duplicate: 'Duplicate' };
/** The state in words, saying why an entry is held when it is not a Review item (see core holdKind). */
export function reviewLabel(state: string, flags: readonly string[] = []): string {
  if (state === 'needs_review') {
    const k = holdKind(flags);
    if (k === 'recheck') return 'Recheck — clearer copy needed';
    if (k === 'correction') return 'Held — correction needed';
  }
  return REVIEW_LABEL[state] ?? state;
}
export const RECON_LABEL: Record<string, string> = { unreconciled: '—', matched: 'Matched', unmatched: 'Not in bank', manually_matched: 'Manual match' };
export const reviewTone = (s: string) => (({ auto_approved: 'ok', approved: 'ok', needs_review: 'warn', rejected: 'bad', duplicate: 'neutral' }) as const)[s as 'approved'] ?? 'neutral';
export const reconTone = (s: string) => (({ matched: 'ok', manually_matched: 'ok', unmatched: 'bad', unreconciled: 'neutral' }) as const)[s as 'matched'] ?? 'neutral';

export const inr = (p: number | null | undefined) => (p == null ? '—' : formatInr(p));

const istParts = (iso: string) => {
  const d = new Date(new Date(iso).getTime() + 330 * 60_000);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth(), d: d.getUTCDate(), hh: d.getUTCHours(), mm: d.getUTCMinutes() };
};
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const istDate = (iso: string | null) => {
  if (!iso) return '—';
  const p = istParts(iso);
  return `${String(p.d).padStart(2, '0')} ${MON[p.m]} ${p.y}`;
};
export const istShortDate = (iso: string | null) => (iso ? `${istParts(iso).d} ${MON[istParts(iso).m]}` : '—');
export const istTime = (iso: string | null) => {
  if (!iso) return '—';
  const p = istParts(iso);
  return `${String(p.hh).padStart(2, '0')}:${String(p.mm).padStart(2, '0')}`;
};
export const istDateTime = (iso: string | null) => (iso ? `${istDate(iso)}, ${istTime(iso)}` : '—');
/** For <input type="datetime-local"> in IST. */
export const toLocalInput = (iso: string | null) => {
  if (!iso) return '';
  const p = istParts(iso);
  const z = (n: number) => String(n).padStart(2, '0');
  return `${p.y}-${z(p.m + 1)}-${z(p.d)}T${z(p.hh)}:${z(p.mm)}`;
};
export const fromLocalInput = (v: string) => (v ? new Date(`${v}:00+05:30`).toISOString() : null);
export const ago = (iso: string) => {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  if (m < 1440) return `${Math.round(m / 60)} h ago`;
  return `${Math.round(m / 1440)} d ago`;
};

export function maskPhone(p: string | null) {
  if (!p) return '';
  const d = p.replace(/\D/g, '');
  return `+${d.slice(0, 2)} ${d.slice(2, 4)}xxx xx${d.slice(-3)}`;
}
