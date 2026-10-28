# ADR 0004 — One-time licence with bring-your-own API keys (replaces §12 billing)

**Status:** accepted (owner decision, 2026-10-28) · **Supersedes:** spec §12, Phase 7 / Gate 7

## Decision
LedgerLens is sold for a one-time licence fee. There are no subscriptions, plans, quotas or Razorpay integration.
Each firm supplies its own provider keys in **Settings → API keys** (owner/admin):

| Key | Required | Used for |
|---|---|---|
| Anthropic API key | yes | Reading screenshots (Haiku → Sonnet fallback) — billed by Anthropic to the firm |
| Resend API key + From address | no | Firm emails (invites, WhatsApp alerts, scheduled exports) from the firm's own domain; otherwise the platform sender |

## Behaviour
- Keys are checked live with the provider before saving (Anthropic: list models; Resend: list domains), stored AES-256-GCM
  encrypted (`firms.anthropic_key_enc`, `resend_key_enc`), never returned by any API — only a `…WXYZ` hint.
- No key (or licence suspended) → captures are stored with status `awaiting_key` (renamed from `quota_hold`); admins get one
  reminder email per day; saving a key re-queues them. Nothing is dropped.
- Usage counters stay, shown as "AI usage this month · ≈ $X on your Anthropic account" so firms can see their spend.
- Plan limits on clients/members/WhatsApp numbers are removed; every feature (scheduled exports, thumbnails) is included.
- Super-admin can suspend/reactivate a firm's licence (`ll_admin_set_firm_status`), logged in the firm's audit log.

## Removed
`plans`, `subscriptions`, `webhook_events` tables; `firms.plan_id/trial_ends_at/past_due_since`; usage warning columns;
`/billing`, `/api/billing/*`, `/api/webhooks/razorpay`, plan editor, pricing cards, `BILLING_PROVIDER`/`RAZORPAY_*` and the
platform `ANTHROPIC_API_KEY` env vars (migrations 0003, 0004).
