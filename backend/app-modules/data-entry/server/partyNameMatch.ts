const tidy = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
const LEGAL = new Set(['pvt', 'private', 'ltd', 'limited', 'llp', 'ms', 'and', 'the', 'co', 'company']);
export const nameWords = (s: string) => s.toLowerCase().replace(/\bm\/s\b/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter((w) => w && !LEGAL.has(w));
/**
 * Are two names one party? `same`: the same words (spacing, "Pvt Ltd", a plural and a person's initial aside);
 * `maybe`: one only says less than the other ("Mani" / "Mani Traders"); `no`: each has a word the other has not.
 */
export function sameName(a: string, b: string): 'same' | 'maybe' | 'no' {
  const words = (s: string) => nameWords(s).filter((w) => w.length > 1).map((w) => (w.length > 4 ? w.replace(/s$/, '') : w));
  const initials = (s: string) => nameWords(s).filter((w) => w.length === 1).sort().join('');
  const x = words(a), y = words(b);
  if (!x.length || !y.length) return tidy(a).toLowerCase() === tidy(b).toLowerCase() ? 'same' : 'no';
  if (x.join('') === y.join('')) return initials(a) && initials(b) && initials(a) !== initials(b) ? 'no' : 'same';
  const [few, many] = x.length <= y.length ? [x, y] : [y, x];
  // A bank cuts long names short: the last word may be only its beginning.
  return few.every((w, i) => many.includes(w) || (i === few.length - 1 && w.length >= 4 && many.some((m) => m.startsWith(w)))) ? 'maybe' : 'no';
}
