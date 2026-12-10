/**
 * One payment = one entry (master prompt §5.5). Decides whether a new proof (screenshot, bill or text) belongs to an
 * existing book entry. Pure: no DB, no I/O. Amounts are integer paise; calendar days are compared in the firm tz.
 */
import { DEFAULT_TZ, localDayNumber } from './dates';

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
  source: 'screenshot' | 'bill' | 'text' | 'manual' | 'statement';
  proofKinds: ProofKind[];
  partyName?: string | null;
  billNo?: string | null;
  utr?: string | null;
  /** a sale / purchase invoice (kept apart from payments) */
  invoice?: boolean;
}

export type MergeDecision =
  | { action: 'new' }
  | { action: 'attach'; entryId: string }
  | { action: 'promote'; entryId: string }
  | { action: 'ambiguous'; candidateIds: string[] }
  | { action: 'duplicate'; entryId: string };

/** Which proof is primary when several describe one payment: screenshot > bill > text > manual. */
export const PROOF_PRIORITY: Readonly<Record<ProofKind | 'manual' | 'statement', number>> = {
  screenshot: 3,
  bill: 2,
  text: 1,
  manual: 0,
  // made from a bank line with no proof: any proof that arrives later fills it in
  statement: 0,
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
  const matches = sameClient.filter(
    (c) =>
      c.amountPaise === p.amountPaise &&
      directionsCompatible(c.direction, p.direction) &&
      c.txnAt != null &&
      Math.abs(localDayNumber(c.txnAt, tz) - day) <= 1 &&
      !c.proofKinds.includes(p.kind),
  );

  // Amount + day is never enough on its own: hard evidence that says "another payment" rules a candidate out
  // (a different bank reference, a different bill number), and a different party holds the pair for a person.
  const plausible = matches.filter((c) => !differentRef(p.utr, c.utr) && !differentRef(p.billNo, c.billNo, normalizeBillNo));
  if (plausible.length === 0) return { action: 'new' };
  if (plausible.length > 1) return { action: 'ambiguous', candidateIds: plausible.map((c) => c.id) };
  const only = plausible[0]!;
  // Names are compared only between like proofs (bill ↔ bill, payment ↔ payment): a UPI screenshot names whoever
  // was paid (often the owner), a bill names the shop — those differing says nothing.
  if ((p.kind === 'bill') === (only.source === 'bill') && partiesDisagree(p.merchant, only.partyName)) return { action: 'ambiguous', candidateIds: [only.id] };
  return PROOF_PRIORITY[p.kind] > PROOF_PRIORITY[only.source]
    ? { action: 'promote', entryId: only.id }
    : { action: 'attach', entryId: only.id };
}

const plainRef = (s: string | null | undefined) => String(s ?? '').replace(/[^a-z0-9]/gi, '').toLowerCase();

/** Both sides carry a reference and the references differ. */
function differentRef(a: string | null | undefined, b: string | null | undefined, norm: (s: string | null | undefined) => string = plainRef): boolean {
  const x = norm(a), y = norm(b);
  return !!x && !!y && x !== y;
}

/** Both names are known and neither contains the other ("Sri Murugan Stores" ≈ "Murugan Stores"; "Ravi" ≠ "Balaji Traders"). */
export function partiesDisagree(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = normalizeMerchant(a), y = normalizeMerchant(b);
  if (x.length < 3 || y.length < 3) return false;
  return !x.includes(y) && !y.includes(x);
}
