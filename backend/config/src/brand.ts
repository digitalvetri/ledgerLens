/** The product name lives here only. Rename freely. */
export const brand = {
  name: 'LedgerLens',
  shortName: 'LL',
  owner: 'DigitalVetri',
  /** Faint mark across every screen. */
  watermark: 'CAPNERO',
  tagline: "Add one number to your client's WhatsApp group. Get a reconciled ledger at month end.",
  supportEmail: 'support@ledgerlens.in',
  salesEmail: 'sales@ledgerlens.in',
  /** Commercial model: one-time licence; each firm uses its own AI (Anthropic) key. Edit the label freely. */
  licence: {
    priceLabel: 'One-time licence',
    priceNote: 'Pay once. No subscription, no per-screenshot fees to us.',
  },
} as const;
