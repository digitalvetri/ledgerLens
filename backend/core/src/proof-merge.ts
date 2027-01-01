/**
 * One payment = one entry (master prompt §5.5). Decides whether a new proof (screenshot, bill or text) belongs to an
 * existing book entry. Pure: no DB, no I/O. Amounts are integer paise; calendar days are compared in the firm tz.
 */
import { DEFAULT_TZ, localDayNumber } from './dates';
import { ROLE_WORDS } from './party-words';

export type ProofKind = 'screenshot' | 'bill' | 'text';

export interface NewProof {
  kind: ProofKind;
  clientId: string;
  amountPaise: number;
  direction: 'inflow' | 'outflow' | 'unknown';
  txnAt: Date;
  merchant?: string | null;
  billNo?: string | null;
  /** bank reference read from the proof (UPI UTR / ref no) */
  utr?: string | null;
}

export interface Candidate {
  id: string;
  clientId: string;
  amountPaise: number;
  direction: 'inflow' | 'outflow' | 'unknown';
  txnAt: Date | null;
  reviewState: 'auto_approved' | 'needs_review' | 'approved' | 'rejected' | 'duplicate';
  source: 'screenshot' | 'bill' | 'text' | 'manual' | 'statement' | 'kanakku';
  proofKinds: ProofKind[];
  partyName?: string | null;
  billNo?: string | null;
  utr?: string | null;
  /** the reference on the bank statement line the entry belongs to */
  bankRef?: string | null;
  /** a sale / purchase invoice (kept apart from payments) */
  invoice?: boolean;
  billKind?: string | null;
  /** one side of a bank ↔ cash transfer */
  transfer?: boolean;
  cash?: boolean;
}

export type MergeDecision =
  | { action: 'new' }
  | { action: 'attach'; entryId: string }
  | { action: 'promote'; entryId: string }
  | { action: 'ambiguous'; candidateIds: string[] }
  | { action: 'duplicate'; entryId: string };

/** Which proof is primary when several describe one payment: screenshot > bill > text > manual. */
export const PROOF_PRIORITY: Readonly<Record<ProofKind | 'manual' | 'statement' | 'kanakku', number>> = {
  screenshot: 3,
  bill: 2,
  text: 1,
  manual: 0,
  // made from a bank line with no proof: any proof that arrives later fills it in
  statement: 0,
  // figures the user entered in Kanakku: a proof that arrives later is added to it and changes nothing
  kanakku: 4,
};

const DEAD_STATES = new Set<Candidate['reviewState']>(['rejected', 'duplicate']);

/** "M/s. Sri Murugan Stores Pvt Ltd" → "srimuruganstores". */
export function normalizeMerchant(s: string | null | undefined): string {
  return String(s ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\bm\/s\.?/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\b(the|pvt|private|ltd|limited|llp|co)\b/g, ' ')
    .replace(/\s+/g, '');
}

/** "INV-0042" ≡ "inv 0042" ≡ "INV/0042". */
function normalizeBillNo(s: string | null | undefined): string {
  return String(s ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

const directionsCompatible = (a: Candidate['direction'], b: Candidate['direction']) =>
  a === 'unknown' || b === 'unknown' || a === b;

export function findSamePayment(p: NewProof, candidates: Candidate[], tz: string = DEFAULT_TZ): MergeDecision {
  const sameClient = candidates.filter((c) => c.clientId === p.clientId && !DEAD_STATES.has(c.reviewState));

  // Duplicate bill: same merchant + bill no + amount, regardless of date.
  if (p.kind === 'bill') {
    const merchant = normalizeMerchant(p.merchant);
    const billNo = normalizeBillNo(p.billNo);
    if (merchant && billNo) {
      const dup = sameClient.find(
        (c) =>
          c.amountPaise === p.amountPaise &&
          normalizeBillNo(c.billNo) === billNo &&
          normalizeMerchant(c.partyName) === merchant,
      );
      if (dup) return { action: 'duplicate', entryId: dup.id };
    }
  }

  const day = localDayNumber(p.txnAt, tz);
  // A typed message and the proof of the same payment can arrive days apart ("paid Shanmugam 5000" on Monday, the
  // bank screenshot on Thursday): when both name the same person the pair is looked for up to a week apart.
  // Otherwise the payment dates must be within a day.
  const textPair = (c: Candidate) => p.kind === 'text' || c.source === 'text';
  const inWindow = (c: Candidate) => {
    const gap = Math.abs(localDayNumber(c.txnAt!, tz) - day);
    return gap <= 1 || (gap <= TEXT_PAIR_DAYS && textPair(c) && partiesAgree(p.merchant, c.partyName));
  };
  const matches = sameClient.filter(
    (c) =>
      c.amountPaise === p.amountPaise &&
      directionsCompatible(c.direction, p.direction) &&
      c.txnAt != null &&
      inWindow(c) &&
      !c.proofKinds.includes(p.kind),
  );

  // Amount + day is never enough on its own: hard evidence that says "another payment" rules a candidate out
  // (a different bank reference, a different bill number), and a different party holds the pair for a person.
  const possible = matches.filter((c) => !differentRef(p.utr, refOf(p, c)) && !differentRef(p.billNo, c.billNo, normalizeBillNo));
  // The same reference is the same payment, whatever else that day has the same amount.
  const exact = possible.filter((c) => sameRef(p.utr, refOf(p, c)));
  const plausible = exact.length ? exact : possible;
  if (plausible.length === 0) return { action: 'new' };
  if (plausible.length > 1) return { action: 'ambiguous', candidateIds: plausible.map((c) => c.id) };
  const only = plausible[0]!;
  // Names are compared only between like proofs (bill ↔ bill, payment ↔ payment): a UPI screenshot names whoever
  // was paid (often the owner), a bill names the shop — those differing says nothing.
  if ((p.kind === 'bill') === (only.source === 'bill' || (only.source === 'kanakku' && !!only.billKind)) && partiesDisagree(p.merchant, only.partyName)) return { action: 'ambiguous', candidateIds: [only.id] };
  // A typed message and a proof with nothing in common but the amount and the day (no person on either side, no
  // reference) are not taken to be one payment: held for the client to say.
  if (textPair(only) && !partiesAgree(p.merchant, only.partyName) && !sameRef(p.utr, refOf(p, only)) && !sameRef(p.billNo, only.billNo, normalizeBillNo))
    return { action: 'ambiguous', candidateIds: [only.id] };
  return PROOF_PRIORITY[p.kind] > PROOF_PRIORITY[only.source]
    ? { action: 'promote', entryId: only.id }
    : { action: 'attach', entryId: only.id };
}

/**
 * A sale / purchase / return typed as a message, and its bill (either may come first): the same invoice when both name
 * the same party, of the same kind and amount, within a week, and no bill number says otherwise. Never by amount alone.
 */
export function findSameInvoiceMessage(p: NewProof & { billKind?: string | null }, candidates: Candidate[], tz: string = DEFAULT_TZ): MergeDecision {
  const day = localDayNumber(p.txnAt, tz);
  const hits = candidates.filter((c) =>
    c.clientId === p.clientId && !DEAD_STATES.has(c.reviewState) && !!p.billKind && c.billKind === p.billKind && c.amountPaise === p.amountPaise &&
    (p.kind === 'text') !== (c.source === 'text') && !c.proofKinds.includes(p.kind) && c.txnAt != null && Math.abs(localDayNumber(c.txnAt, tz) - day) <= TEXT_PAIR_DAYS &&
    partiesAgree(p.merchant, c.partyName) && !differentRef(p.billNo, c.billNo, normalizeBillNo));
  if (!hits.length) return { action: 'new' };
  if (hits.length > 1) return { action: 'ambiguous', candidateIds: hits.map((c) => c.id) };
  return { action: p.kind === 'text' ? 'attach' : 'promote', entryId: hits[0]!.id };
}

const plainRef = (s: string | null | undefined) => String(s ?? '').replace(/[^a-z0-9]/gi, '').toLowerCase();

/** How many days apart a typed message and its proof may be, when both name the same person. */
export const TEXT_PAIR_DAYS = 7;

const UPI_REF = /^\d{12}$/;
/**
 * The entry's reference. One made from a bank statement line has none of its own: the line's UPI number stands in, but
 * only against another UPI number (a NEFT / cheque number is written differently on each side and proves nothing).
 */
const refOf = (p: NewProof, c: Candidate) => c.utr ?? (c.bankRef && UPI_REF.test(c.bankRef) && UPI_REF.test(p.utr ?? '') ? c.bankRef : null);

/** Both sides carry a reference and it is the same. */
function sameRef(a: string | null | undefined, b: string | null | undefined, norm: (s: string | null | undefined) => string = plainRef): boolean {
  const x = norm(a), y = norm(b);
  return !!x && x === y;
}

/** Words that do not tell one business or person from another. */
const COMMON_NAME_WORDS = new Set([
  'sri', 'shri', 'smt', 'thiru', 'mr', 'mrs', 'ms', 'the', 'and', 'son', 'sons', 'co', 'company', 'pvt', 'private', 'ltd', 'limited', 'llp',
  'stores', 'store', 'traders', 'trading', 'enterprises', 'enterprise', 'agencies', 'agency', 'industries', 'services', 'service', 'solutions',
  'associates', 'and', 'brothers', 'bros', 'group', 'india', 'bank', 'mart', 'shop', 'centre', 'center',
]);
const nameTokens = (s: string | null | undefined) =>
  String(s ?? '').normalize('NFKC').toLowerCase().replace(/@.*$/, '').replace(/[^a-z\s]+/g, ' ').split(/\s+/).filter((w) => w.length >= 3 && !COMMON_NAME_WORDS.has(w) && !ROLE_WORDS.has(w));

/**
 * Both names are known and say the same person or business: one contains the other ("Sri Murugan Stores" ≈ "Murugan
 * Stores") or they share a distinguishing word ("Plumber Shanmugam" ≈ "SHANMUGAM K").
 */
export function partiesAgree(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = normalizeMerchant(a), y = normalizeMerchant(b);
  if (x.length < 3 || y.length < 3) return false;
  if (x.includes(y) || y.includes(x)) return true;
  const tb = new Set(nameTokens(b));
  return nameTokens(a).some((w) => tb.has(w));
}

/** Both sides carry a reference and the references differ. */
function differentRef(a: string | null | undefined, b: string | null | undefined, norm: (s: string | null | undefined) => string = plainRef): boolean {
  const x = norm(a), y = norm(b);
  return !!x && !!y && x !== y;
}

/** Both names are known and neither contains the other ("Sri Murugan Stores" ≈ "Murugan Stores"; "Ravi" ≠ "Balaji Traders"). */
export function partiesDisagree(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = normalizeMerchant(a), y = normalizeMerchant(b);
  if (x.length < 3 || y.length < 3) return false;
  return !partiesAgree(a, b);
}
