import { and, eq, sql, transactions, type SQL } from '@ledgerlens/db';
import { CORRECTION_FLAGS, RECHECK_FLAGS, REVIEW_FLAGS } from '@ledgerlens/core/validate';

/**
 * What waits in Review: only readings Capnero was not sure of (needs_review) — a crop, a missing UTR,
 * a low-confidence field, a pending/failed status and the like. Sure readings (auto_approved) go straight to the
 * Ledger and are ready to post in Data entry without a person approving them first.
 */
export function inReviewQueue() {
  return and(eq(transactions.reviewState, 'needs_review'), notHeldElsewhere(), onLiveClient(sql`${transactions.clientId}`))!;
}

/** Off the books until someone fixes it (Recheck / correction): an unreadable value, or figures that do not hold together. */
export function heldForFix() {
  return and(eq(transactions.reviewState, 'needs_review'), sql`not ${notHeldElsewhere()}`, onLiveClient(sql`${transactions.clientId}`))!;
}

export const arr = (xs: readonly string[]) => sql.raw(`array[${xs.map((x) => `'${x}'`).join(',')}]::text[]`);
/**
 * Review is for what a person must interpret (handwriting, possible duplicates, edited screenshots) and for the
 * maker-checker. An entry held only because a value is unreadable (Recheck) or the figures do not hold together
 * (correction) is not a Review item: it waits on its document / in the Ledger with the exact issue. Once a person
 * has touched it (reopened, or approved before), it is theirs to finish in Review.
 */
export function notHeldElsewhere(alias = 'transactions') {
  const flags = sql.raw(`"${alias}"."validation_flags"`), by = sql.raw(`"${alias}"."reviewed_by"`);
  return sql`(${flags} && ${arr(REVIEW_FLAGS)} or not (${flags} && ${arr([...RECHECK_FLAGS, ...CORRECTION_FLAGS])}) or ${by} is not null)`;
}

/** Rows of a client that is not removed (archived), or of no client yet. Removed clients drop out of Review and Home. */
export function onLiveClient(clientIdColumn: SQL) {
  return sql`(${clientIdColumn} is null or exists (select 1 from clients k where k.id = ${clientIdColumn} and k.archived_at is null))`;
}
