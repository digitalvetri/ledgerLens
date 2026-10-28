# ADR 0003 — Near-duplicate screenshots (pHash)

**Status:** accepted · **Spec:** §9.1 `DUP_IMAGE` ("pHash distance ≤ 4 within 90 days → duplicate (pHash: review)")

## Context
The first implementation flagged every capture whose 64-bit DCT pHash was within Hamming distance 4 of any
earlier capture. On realistic data this flagged ~75% of all screenshots: receipts from the same UPI app share
one template (header colour, big tick, amount block), and a 32×32 grayscale thumbnail of two *different*
payments is perceptually almost identical. Only the text differs.

## Decision
- **Exact duplicate** (same sha256 within 90 days) → `review_state = duplicate`, no model call, not charged. Unchanged.
- **Near duplicate** (pHash ≤ 4) → `DUP_IMAGE_SIMILAR` (critical → needs_review) **only if** this capture has
  no readable UTR **and** the candidate's amount is equal **and** the receipt date-time matches to the minute
  (or this capture's date was unreadable). A readable UTR identifies the payment (equal UTRs → `DUP_UTR`);
  recurring equal amounts (rent, fixed fees) on different days are not duplicates.
- This catches the realistic near-duplicate cases (a re-screenshot, cropped/recompressed forward of the same
  receipt where the UTR was cut off) without flooding Review.

## Consequences
- Review volume on the demo dataset dropped from 61/64 to the expected exception rate.
- A forwarded image that WhatsApp re-encodes (different sha256) with a readable UTR is caught by `DUP_UTR`.
