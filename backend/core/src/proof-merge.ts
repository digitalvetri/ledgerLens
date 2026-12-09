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

  if (matches.length === 0) return { action: 'new' };
  if (matches.length > 1) return { action: 'ambiguous', candidateIds: matches.map((c) => c.id) };
  const only = matches[0]!;
  return PROOF_PRIORITY[p.kind] > PROOF_PRIORITY[only.source]
    ? { action: 'promote', entryId: only.id }
    : { action: 'attach', entryId: only.id };
}
