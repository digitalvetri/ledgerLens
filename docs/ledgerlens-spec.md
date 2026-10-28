# LedgerLens — Product & Build Specification
### WhatsApp UPI-screenshot capture → verified ledger, for auditors and CA firms
**Owner:** DigitalVetri · **Spec version:** 1.0 · **Status:** Ready for build
**Working name:** "LedgerLens" (rename freely — the name lives in `config/brand.ts` only)

> This document is the single source of truth. Claude Code (or any developer) builds from this file alone.
> Every phase ends with a **Verification Gate**. A phase is not done until the evidence listed in its gate is pasted back. No silent failures.
> Paste-ready build prompts are at the end (§17).

---

## 0. Table of contents

1. Product summary
2. Users, roles, and tenancy
3. Core user journeys
4. System architecture
5. Tech stack (and why)
6. Data model
7. WhatsApp ingestion (Evolution API)
8. Extraction pipeline (Claude vision)
9. Validation, deduplication, and confidence
10. Reconciliation with bank statements
11. Exports
12. Billing, plans, and usage limits
13. Design system — "Sovereign"
14. Screens & ASCII wireframes (desktop + mobile)
15. Security, privacy, and compliance
16. Build phases with verification gates
17. Paste-ready Claude Code prompts
18. Appendices (env vars, prompt text, golden-set format, risks)

---

## 1. Product summary

**Problem.** Bookkeeping teams and their clients share UPI payment screenshots (GPay, PhonePe, Paytm, BHIM, bank apps) in WhatsApp groups. Auditors manually type the amount, UTR, and party details into Excel. This takes hours, introduces typos, and gives no protection against fake or edited screenshots.

**Solution.** The auditor links a dedicated WhatsApp number to LedgerLens and adds it to each client's bookkeeping group. Every screenshot posted is captured automatically, read by AI, validated, deduplicated, and placed in a clean ledger per client. Anything uncertain goes to a review queue. At month end the ledger is reconciled against the bank statement and exported to Excel.

**One-line pitch.** *"Add one number to your client's WhatsApp group. Get a reconciled ledger at month end."*

**What makes it audit-grade (not just OCR):**
1. Original image stored next to every row (evidence trail).
2. Field-level validation + confidence; uncertain rows never silently enter the ledger.
3. UTR-based duplicate detection.
4. Bank-statement reconciliation that flags screenshots with no matching bank entry (possible fake/edited/failed payment).
5. Full edit history on every row (who changed what, when).

**Business model.** Monthly subscription per firm, tiered by screenshots processed per month (§12).

---

## 2. Users, roles, and tenancy

### 2.1 Tenancy model
```
Platform (DigitalVetri super-admin)
 └── Firm (tenant) — an auditor / CA firm; pays the subscription
      ├── Members (users) with roles
      ├── WhatsApp connection(s) — linked number(s)
      └── Clients — the firm's customers
           └── Groups — one or more WhatsApp groups mapped to the client
                └── Captures → Transactions
```
- Every business table carries `firm_id`. Isolation enforced twice: application repository layer **and** Postgres Row-Level Security (§15).
- A WhatsApp group maps to exactly one client. A client may have many groups.
- **The WhatsApp group is the primary ledger unit.** Every group has its own ledger and its own Excel file (§11). Clients are an optional grouping layer on top.
- **Default for speed:** during group mapping, "Auto-create one client per group" is ON — each group becomes a client named after the group. The auditor only changes this when two groups belong to the same client.

### 2.2 Roles
| Role | Can do |
|---|---|
| **Owner** | Everything, incl. billing, delete firm, transfer ownership |
| **Admin** | Manage members, clients, groups, WhatsApp connection, settings |
| **Staff** | Review/edit/approve transactions, run reconciliation, export |
| **Viewer** | Read-only (e.g., a junior or the client themselves — phase 3) |
| **Super-admin** | DigitalVetri only. Platform console (§14.12). Never exposed in tenant UI |

---

## 3. Core user journeys

**J1 — First-time setup (target: under 5 minutes)**
Sign up → create firm → choose plan (14-day trial, no card) → connect WhatsApp (scan QR with a dedicated phone) → app lists the groups the number is in → map each group to a client (create clients inline) → done. Next screenshot posted appears live.

**J2 — Daily flow (zero effort)**
Staff post screenshots in the group as they already do. LedgerLens captures, extracts, validates. Passed rows land in the ledger; failed rows land in Review. Dashboard shows today's count and review backlog.

**J3 — Review (target: under 5 seconds per item)**
Review queue shows image left, extracted fields right, failing fields highlighted. Keyboard: `A` approve, `E` edit, `R` reject (not a payment), `D` mark duplicate, `J/K` next/previous.

**J4 — Month-end close**
Upload bank statement (CSV/XLSX) → map columns once per bank (saved) → auto-match → review unmatched → export Excel per client per month (ledger + summary + exceptions).

**J5 — Upgrade**
Usage hits 80% → banner + email. At 100% captures still store but extraction pauses with status `quota_hold`; upgrading releases the queue automatically. Nothing is ever dropped.

---

## 4. System architecture

```
┌──────────────────────────┐        ┌───────────────────────────────────────────┐
│  Client WhatsApp groups  │        │                VPS (Docker Compose)        │
│  (staff post screenshots)│        │                                            │
└────────────┬─────────────┘        │  ┌──────────────┐   webhook   ┌──────────┐ │
             │ (linked device)      │  │ Evolution API├────────────►│   web    │ │
             └──────────────────────┼─►│  (instances) │◄────────────┤ Next.js  │ │
                                    │  └──────────────┘  REST calls │ UI + API │ │
                                    │                               └────┬─────┘ │
                                    │        ┌──────────┐  enqueue       │       │
                                    │        │  Redis   │◄───────────────┘       │
                                    │        │ (BullMQ) │                        │
                                    │        └────┬─────┘                        │
                                    │             ▼                              │
                                    │        ┌──────────┐    ┌───────────────┐   │
                                    │        │  worker  ├───►│  PostgreSQL   │   │
                                    │        │  (Node)  │    │  (RLS on)     │   │
                                    │        └──┬────┬──┘    └───────────────┘   │
                                    │  Caddy (TLS reverse proxy)                 │
                                    └───────────┼────┼───────────────────────────┘
                                                │    │
                              Claude API ◄──────┘    └──────► Object storage (R2/S3)
                         (Haiku → Sonnet fallback)              images, exports
                                                │
                                         Razorpay (billing webhooks → web)
```

**Services**
| Service | Responsibility |
|---|---|
| `web` | Next.js app: UI, auth, REST/route handlers, Evolution + Razorpay webhook receivers, SSE for live updates |
| `worker` | BullMQ consumers: `extract`, `reconcile`, `export`, `media-cleanup`, `usage-rollup` |
| `evolution` | Evolution API v2, one instance per firm connection |
| `postgres` | Primary data store, RLS enabled |
| `redis` | Queues, rate limits, SSE fan-out (pub/sub) |
| `caddy` | TLS, HTTP/2, compression, security headers |

**Why not n8n for the SaaS:** n8n was right for a single-client pilot. For a multi-tenant product we need tenant isolation, retries with idempotency, quotas, and versioned code — a typed worker is cheaper to run and safer.

---

## 5. Tech stack

| Layer | Choice | Reason |
|---|---|---|
| Language | TypeScript (strict) everywhere | One language across web/worker/shared |
| Monorepo | pnpm workspaces + Turborepo | `apps/web`, `apps/worker`, `packages/{db,core,ui,config}` |
| Web | Next.js (App Router, latest stable), React Server Components | SSR speed, route handlers for APIs |
| UI | Tailwind CSS + shadcn/ui (restyled to Sovereign tokens) + Radix primitives | Accessible, fully themeable |
| Tables | TanStack Table + TanStack Virtual | 10k+ rows smooth |
| Forms | react-hook-form + zod | Shared validation schemas client/server |
| Charts | Recharts (restyled) | Light, adequate |
| Motion | Framer Motion (respect `prefers-reduced-motion`) | Subtle transitions only |
| DB | PostgreSQL 16 + Drizzle ORM + drizzle-kit migrations | Typed SQL, RLS-friendly |
| Auth | Better Auth (email+password, magic link, Google, TOTP 2FA, organizations) | Self-hosted, org/role support |
| Queue | BullMQ on Redis | Retries, backoff, concurrency, priorities |
| Storage | Cloudflare R2 (S3 API) — or MinIO self-hosted | No egress fees |
| AI | Anthropic TypeScript SDK; `claude-haiku-5-5` primary, `claude-sonnet-5-5` fallback | Cost/accuracy balance |
| WhatsApp | Evolution API v2 (self-hosted) | Free, supports groups + media |
| Billing | Razorpay Subscriptions | INR, UPI autopay, GST invoices |
| Email | Resend (or SES) + React Email | Transactional mail |
| Excel | exceljs | Styled multi-sheet .xlsx |
| Observability | Sentry (errors), pino logs → Better Stack/Loki, uptime checks | Production visibility |
| Testing | Vitest (unit), Playwright (e2e + visual), eval harness for extraction | Gates rely on these |
| Deploy | Docker Compose on one VPS (India region) + Caddy; GitHub Actions CI | Low cost to start |

**Repo layout**
```
ledgerlens/
├─ apps/
│  ├─ web/                 Next.js app
│  │  ├─ app/(marketing)/  landing, pricing, legal
│  │  ├─ app/(auth)/       sign-in, sign-up, invite
│  │  ├─ app/(app)/        tenant app (dashboard, review, ...)
│  │  ├─ app/(admin)/      super-admin console
│  │  └─ app/api/          route handlers + webhooks
│  └─ worker/              BullMQ processors
├─ packages/
│  ├─ db/                  drizzle schema, migrations, RLS SQL, seed
│  ├─ core/                extraction, validation, reconciliation, money, utr utils
│  ├─ ui/                  Sovereign tokens + components
│  └─ config/              brand.ts, plans.ts, env schema (zod)
├─ eval/                   golden set + accuracy runner
├─ infra/                  docker-compose.yml, Caddyfile, backup scripts
└─ docs/                   this spec, ADRs
```

---

## 6. Data model

All tables: `id uuid pk default gen_random_uuid()`, `created_at timestamptz`, `updated_at timestamptz`. Money is **always integer paise** (`bigint`). Never floats.

```
firms               id, name, slug, gstin?, plan_id, trial_ends_at, status(active|past_due|suspended|cancelled),
                    settings jsonb (auto_approve_threshold, retention_months, timezone='Asia/Kolkata', react_on_capture=false)
users               id, name, email, phone?, avatar_url, two_factor_enabled            (Better Auth managed)
memberships         id, firm_id, user_id, role(owner|admin|staff|viewer), invited_by, status
wa_connections      id, firm_id, evolution_instance, phone_number, display_name, status(pending_qr|connected|disconnected|banned),
                    webhook_secret (encrypted), last_seen_at
clients             id, firm_id, name, code?, gstin?, notes, archived_at?
client_groups       id, firm_id, client_id, wa_connection_id, group_jid (unique per connection), group_name,
                    capture_enabled bool default true, joined_at,
                    bot_is_admin bool, invite_code (encrypted)?, invite_fetched_at?
captures            id, firm_id, client_id, client_group_id, wa_message_id (unique per connection), sender_jid,
                    sender_phone? (E.164, null when hidden/@lid), sender_name, resubmission_of?,
                    message_ts, caption?, image_key, image_sha256, image_phash, mime, bytes,
                    status(received|queued|processing|extracted|not_payment|quota_hold|failed), error?, attempts
transactions        id, firm_id, client_id, capture_id (unique), short_id char(8) (unique per firm),
                    amount_paise bigint, currency='INR', txn_at timestamptz?,
                    utr char(12)?, upi_txn_id?, provider(gpay|phonepe|paytm|bhim|bank_app|other),
                    txn_status(success|failed|pending|unknown),
                    payer_name?, payer_vpa?, payer_account_masked?, payer_bank?,
                    payee_name?, payee_vpa?, payee_account_masked?, payee_bank?,
                    remarks?, category?, direction(outflow|inflow|unknown),
                    field_confidence jsonb, overall_confidence numeric(4,3),
                    validation_flags text[], model_used, extraction_raw jsonb,
                    review_state(auto_approved|needs_review|approved|rejected|duplicate),
                    duplicate_of uuid?, reviewed_by?, reviewed_at?,
                    recon_state(unreconciled|matched|unmatched|manually_matched), bank_line_id?
transaction_edits   id, firm_id, transaction_id, user_id, field, old_value, new_value, created_at   (append-only)
bank_statements     id, firm_id, client_id, bank_name, account_masked, period_start, period_end, file_key, mapping_id, row_count
bank_mappings       id, firm_id, bank_name, column_map jsonb, date_format, header_row        (reusable per bank)
bank_lines          id, firm_id, statement_id, posted_at, narration, ref_no?, extracted_utr?, debit_paise, credit_paise, balance_paise?,
                    match_state(unmatched|matched|ignored), transaction_id?
exports             id, firm_id, scope(group|client|all_groups), client_group_id?, client_id?, period_start, period_end,
                    kind(xlsx|csv|zip), status(queued|building|ready|failed), file_key, file_count, requested_by,
                    schedule_id?
export_schedules    id, firm_id, frequency(monthly|weekly|daily), day_of_month?, weekday?, scope, client_group_ids uuid[]?,
                    email_to text[], active bool
plans               id, code(trial|starter|pro|firm), name, price_paise_monthly, screenshot_quota, member_limit, client_limit,
                    wa_connection_limit, features jsonb, razorpay_plan_id
subscriptions       id, firm_id, plan_id, razorpay_subscription_id, status, current_period_start, current_period_end
usage_counters      firm_id, period (YYYY-MM), captures_processed, ai_calls_haiku, ai_calls_sonnet   (pk firm_id+period)
audit_log           id, firm_id, actor_user_id?, action, entity, entity_id, meta jsonb, ip, created_at      (append-only)
```

**Indexes (minimum)**
- `transactions (firm_id, client_id, txn_at desc)`
- `transactions (firm_id, review_state)` partial where `review_state='needs_review'`
- `unique transactions (firm_id, utr) where utr is not null and review_state <> 'duplicate'`
- `captures (firm_id, image_sha256)`
- `unique captures (wa_message_id, client_group_id)`
- `bank_lines (firm_id, extracted_utr)`

---

## 7. WhatsApp ingestion (Evolution API)

> ⚠️ **Risk disclosure (must appear in onboarding and Terms):** Evolution API connects as a WhatsApp linked device. This is not Meta's official Business API; WhatsApp may restrict or ban the linked number. Firms must use a **dedicated number**, never a personal or primary business number. Product must survive a ban: reconnecting a new number re-maps existing groups by `group_jid` after the new number is added to them.

### 7.1 Connection flow
1. Admin clicks **Connect WhatsApp** → `POST /api/wa/connections`.
2. Server calls Evolution `POST /instance/create` with instance name `firm_{firmId}_{shortid}`, `qrcode: true`, integration `WHATSAPP-BAILEYS`.
3. Server sets webhook for that instance → `https://{APP_URL}/api/webhooks/evolution/{connectionId}` with events `QRCODE_UPDATED`, `CONNECTION_UPDATE`, `MESSAGES_UPSERT`, `GROUPS_UPSERT`, plus header `x-ll-secret: {webhook_secret}`.
4. UI shows the QR (refreshes via SSE on `QRCODE_UPDATED`). User scans from the dedicated phone (WhatsApp → Linked devices).
5. On `CONNECTION_UPDATE` = open → status `connected`, fetch groups (`GET /group/fetchAllGroups/{instance}?getParticipants=false`) → show group-mapping step.

> **Verify endpoint names and payload shapes against the exact Evolution API version pinned in `docker-compose.yml`** — record the version and any differences in `docs/adr/0002-evolution-api.md`. This is part of Gate 2.

### 7.2 Webhook handling (`MESSAGES_UPSERT`)
```
1. Verify x-ll-secret (constant-time compare). Reject 401 otherwise.
2. Ignore if: fromMe, not a group JID (@g.us), group not mapped, capture_enabled=false.
3. Accept only imageMessage (phase 1). documentMessage with image/pdf mime → phase 3.
4. Idempotency: insert captures row ON CONFLICT (wa_message_id, client_group_id) DO NOTHING. If no insert → 200 and stop.
5. Respond 200 within 300 ms. Everything else is async.
6. Enqueue job `ingest-media` { captureId }.
```
**ingest-media job:** call Evolution `POST /chat/getBase64FromMediaMessage/{instance}` → decode → compute sha256 + perceptual hash (sharp + blockhash) → normalize (auto-rotate, max 2000px long edge, keep original too) → upload to `r2://{firmId}/{clientId}/{yyyy}/{mm}/{captureId}.{ext}` → status `queued` → enqueue `extract`.

**Group links:** on group sync and daily, for each mapped group check whether the linked number is admin. If yes, fetch the invite code (Evolution group invite-code endpoint — confirm exact path in ADR 0002), store encrypted in `client_groups.invite_code`. If no, store `bot_is_admin=false` and show a hint on the group row: "Make this number a group admin to include an 'Open in WhatsApp' link in exports."

**Sender phone:** derive `sender_phone` from the participant JID only when it is a phone JID (`@s.whatsapp.net`). If it is a privacy ID (`@lid`), store `null` and keep `sender_name` (push name). Never guess.

**Connection health:** `CONNECTION_UPDATE` close → status `disconnected`, banner in app + email to admins. Cron every 10 min pings each instance state.

**Optional group feedback (off by default):** react ✅ on processed, ⚠️ on needs-review. Off by default because bot activity raises ban risk.

---

## 8. Extraction pipeline (Claude vision)

### 8.1 Flow
```
extract job
 ├─ quota check → over limit? status=quota_hold, stop (released on upgrade/new period)
 ├─ exact dup? same image_sha256 in firm within 90 days → transaction review_state=duplicate, duplicate_of=…
 ├─ call Haiku (tool-use, forced JSON schema)
 ├─ is_payment_screenshot=false → captures.status=not_payment (visible in "Other images" tab), stop
 ├─ run validation (§9)
 ├─ all critical checks pass AND overall_confidence ≥ firm threshold (default 0.90) → auto_approved
 ├─ else → retry once with Sonnet → re-validate
 │      ├─ pass → auto_approved (model_used=sonnet)
 │      └─ fail → needs_review (keep best attempt, flags listed)
 └─ UTR dup check → review_state=duplicate if UTR exists in firm
```
- Concurrency per worker: 8. Per-firm fairness: BullMQ group key = firmId.
- Retries: 3 with exponential backoff on API/network errors only (not on validation failures).
- Every AI call logged to `usage_counters` and `extraction_raw` (model, tokens, latency).

### 8.2 Structured output schema (tool `record_upi_transaction`)
```json
{
  "is_payment_screenshot": true,
  "provider": "gpay | phonepe | paytm | bhim | bank_app | other",
  "txn_status": "success | failed | pending | unknown",
  "amount": "string exactly as shown, e.g. '1,250.00'",
  "txn_datetime": "string as shown, e.g. '27 Oct 2026, 4:12 pm'",
  "utr": "string or null — 12 digits labelled UTR / UPI Ref No / UPI transaction ID (numeric)",
  "upi_txn_id": "string or null — alphanumeric transaction ID if separate from UTR",
  "payer": { "name": "string|null", "vpa": "string|null", "account_masked": "string|null", "bank": "string|null" },
  "payee": { "name": "string|null", "vpa": "string|null", "account_masked": "string|null", "bank": "string|null" },
  "remarks": "string|null",
  "screenshot_perspective": "sender | receiver | unknown",
  "field_confidence": { "amount": 0.0, "utr": 0.0, "txn_datetime": 0.0, "payer": 0.0, "payee": 0.0, "txn_status": 0.0 },
  "issues": ["cropped", "blurry", "multiple_transactions", "edited_suspected", "non_english", "..."]
}
```
- The model returns raw strings; **parsing into paise/timestamps happens in code** (`packages/core/parse.ts`), never by the model.
- `direction` derived in code: sender perspective → `outflow`; receiver → `inflow`.
- Full prompt text in Appendix B.

### 8.3 Cost guardrails
- Normalize images before sending (≤2000px long edge, JPEG q85).
- Haiku first; Sonnet only on validation failure (expected well under 10% of captures — measure in eval).
- Prompt caching on the system prompt.
- Track cost per firm per month in super-admin console; alert if a firm exceeds 2× plan expectation.

---

## 9. Validation, deduplication, and confidence

### 9.1 Validation rules (`packages/core/validate.ts`)
| Code | Rule | Severity |
|---|---|---|
| `AMOUNT_MISSING` | amount absent/unparseable | critical |
| `AMOUNT_RANGE` | amount ≤ 0 or > firm max (default ₹10,00,000) | critical |
| `UTR_FORMAT` | UTR present but not exactly 12 digits | critical |
| `UTR_MISSING` | no UTR and no upi_txn_id | critical |
| `DATE_FUTURE` | txn_at > message_ts + 10 min | critical |
| `DATE_STALE` | txn_at older than message_ts − 45 days | warning |
| `DATE_MISSING` | no parseable date (fallback to message_ts, flagged) | warning |
| `STATUS_NOT_SUCCESS` | txn_status ≠ success | critical (always review) |
| `LOW_CONF_FIELD` | any critical field confidence < 0.85 | critical |
| `VPA_FORMAT` | VPA present but fails `^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z]{2,64}$` | warning |
| `MULTI_TXN` | issues contains multiple_transactions | critical |
| `EDIT_SUSPECTED` | issues contains edited_suspected | critical |
| `DUP_UTR` | UTR already exists in firm | → duplicate |
| `DUP_IMAGE` | same sha256, or pHash distance ≤ 4 within 90 days | → duplicate (pHash: review) |

Critical flag → `needs_review`. Warnings shown as chips but don't block auto-approve.

### 9.2 Parsing utilities (unit-tested)
- `parseInrToPaise("₹1,23,456.50") → 12345650`; handles `Rs`, `INR`, Indian and western grouping, no decimals.
- `parseUpiDate(str, tz='Asia/Kolkata')` handles at least 12 formats seen in GPay/PhonePe/Paytm/bank apps; test fixtures required.
- `extractUtrFromNarration(narration)` for bank lines (e.g., `UPI/330112345678/...`).

---

## 10. Reconciliation with bank statements

**Upload:** CSV or XLSX (PDF statements → phase 3 via text extraction). Max 10 MB.

**Mapping:** first upload per bank → column-mapping UI (date, narration, ref, debit, credit, balance; date format; header row). Saved to `bank_mappings`, auto-suggested next time by header fingerprint.

**Matching algorithm (worker `reconcile`):**
```
Pass 1  exact UTR: bank_line.extracted_utr or ref_no == transaction.utr                → matched (confidence high)
Pass 2  amount + date: same amount, |date diff| ≤ 1 day, same direction, unique candidate → matched (confidence medium, shown)
Pass 3  leftovers:
        transaction without bank line → "Screenshot not in bank" (RED — possible fake/failed/other account)
        bank line without transaction → "Bank entry without screenshot" (AMBER)
```
UI lets staff manually match/unmatch; every change goes to `audit_log`.

---

## 11. Exports

### 11.1 One Excel file per WhatsApp group (default)
Every mapped group gets its **own** .xlsx. Three ways to get them:

| Action | Where | Output |
|---|---|---|
| **Download this group** | Group row ⋯ menu, group detail page, ledger filtered to one group | One `.xlsx` |
| **Download all groups** | Exports page, gold button | One `.zip` with one `.xlsx` per group that has activity in the period (empty groups skipped, listed in `_index.xlsx`) |
| **Scheduled** | Exports → Schedules | e.g. on the 1st of every month, build all groups for last month and email the ZIP link to chosen addresses |

**File naming** (safe for Windows/Excel, unique, sortable):
`{YYYY-MM}_{GroupName}_{shortGroupId}.xlsx` → `2026-10_Ravi-Textiles-Accounts_7f3a.xlsx`
- Group name sanitized: strip emoji and `\ / : * ? " < > |`, spaces → `-`, max 60 chars; `shortGroupId` (4 chars) prevents collisions when two groups share a name.
- ZIP name: `{YYYY-MM}_{FirmSlug}_all-groups.zip`, containing `_index.xlsx` (group, client, file name, row count, total in, total out, needs-review count) + one file per group.

**Build:** worker job `export` streams each workbook (exceljs streaming writer) and the ZIP (archiver) straight to storage — memory stays flat even for 100+ groups. Progress shown live (SSE): "Building 23 of 41 groups".

**Same-period re-export** overwrites nothing: each export is a new row with its own file, so earlier downloads stay valid for audit.

### 11.2 Workbook contents
**Excel (exceljs)** — per group, sheets as below. A client-level export (all groups of one client in one workbook, with a "Group" column) remains available as a secondary option:
0. Header block on every sheet (rows 1–3): firm name, group name, client, period, generated-at, "Generated by LedgerLens".
1. **Ledger** — Date, Time, Amount (₹, numeric), Direction, UTR (as text, never scientific notation), Provider, Payer, Payer VPA, Payee, Payee VPA, Remarks, Status, Review state, Recon state, Posted by, Image link (signed, 7-day) .
2. **Summary** — totals in/out, count by provider, count by review/recon state.
3. **Exceptions** — needs-review, rejected, duplicates, unmatched both directions.
4. **Audit trail** — edits within the period.
Header row frozen, auto-filter on, amounts formatted `₹#,##,##0.00`, Indian date format.

### 11.3 Links inside every Excel file
Links are what make the file audit-grade: every number can be traced back to its evidence in one click.

**Per-row link columns (Ledger + Exceptions sheets)**
| Column | Cell text | Opens | Notes |
|---|---|---|---|
| **Screenshot** | `View` | `{APP_URL}/r/{txnShortId}` → original image, full screen | Permanent link (never expires). Requires login + firm permission, then serves a fresh 5-min signed URL. Never put raw storage URLs in Excel |
| **Record** | `Open` | `{APP_URL}/t/{txnId}` → transaction page in LedgerLens | Fields, confidence, edit history, recon match, "Ask in group" button |
| **Sender** | sender name, e.g. `Suresh` | `https://wa.me/{senderPhone}` → opens a WhatsApp chat with the person who posted it | Only when the sender's phone number is known. WhatsApp may hide numbers in groups (privacy IDs ending `@lid`); then the cell shows the name only, no link |
| **Message ref** | `28 Oct 2026, 10:44 · "Inv 2231"` | (plain text) | Posted time + caption, so the auditor can find the original in WhatsApp using search or "search by date" |

**Header block links (rows 1–3 of each group file)**
- **Open WhatsApp group** → `https://chat.whatsapp.com/{inviteCode}`. For a member, this link opens the group directly in WhatsApp (phone or WhatsApp Web).
  - The invite code can only be fetched when the linked number is a **group admin**. Onboarding asks the auditor to make the number admin (optional). If it's not admin, the link is omitted and the header shows the group name only.
  - The link is the group's real invite link: anyone holding the file could join the group. Setting **"Include WhatsApp group link in exports"** is OFF by default; turn on per firm.
- **Open this ledger in LedgerLens** → `{APP_URL}/ledger?group={groupId}&period={YYYY-MM}`.

**What is not possible:** WhatsApp has no link that jumps to one specific message inside a group. The closest is opening the group (above) plus the Message ref text for searching. Do not attempt workarounds.

**Implementation**
- exceljs hyperlink cells: `{ text: 'View', hyperlink: url, tooltip: 'Open original screenshot' }`, styled ink-blue underline, column width fixed.
- Links work in Excel desktop, Excel mobile, Google Sheets (after upload), and LibreOffice — verify in Gate 5.
- Optional per-export toggle **"Embed thumbnails"** (off by default): inserts a 96px thumbnail per row in a Thumb column. Warn that file size grows roughly 15–30 KB per row.
- Short links: `txnShortId` is an 8-char base62 id, unique per firm, stored on `transactions`.
- `/r/` and `/t/` routes: if not logged in → sign-in → redirect back. If the user is in a different firm → 404 (never reveal existence).

### 11.4 Linking back to WhatsApp from the app — "Ask in group"
From the review screen or transaction page, staff can send a reply **in the original group, quoting the original screenshot**, e.g. "Screenshot is cropped — please resend showing the UTR."
- Uses Evolution `sendText` with the original message as the quoted message, so it appears as a WhatsApp reply to that exact screenshot.
- Preset messages (editable per firm): *Cropped — resend full screenshot* · *UTR not visible* · *Payment shows pending/failed — confirm status* · *Duplicate — already received*.
- Always a manual, human click. Never automatic, to keep bot activity (and ban risk) low. Rate-limited to 20 replies per group per day.
- Logged to `audit_log` and shown on the transaction's history.
- When the staff member in the group resends, the new capture is auto-linked as `resubmission_of` if posted as a reply to the bot's message.

CSV export of the Ledger sheet also available (links appear as plain URLs). **Phase 3:** Tally XML vouchers, Google Sheets live sync, Zoho Books.

---

## 12. Billing, plans, and usage limits

> Prices below are **suggested starting points** for Vetri to confirm; they live in `packages/config/plans.ts` and the `plans` table — no hard-coded prices in UI.

| Plan | Suggested ₹/month | Screenshots/month | Clients | Members | WA numbers |
|---|---|---|---|---|---|
| Trial (14 days) | 0 | 300 | 5 | 2 | 1 |
| Starter | 1,499 | 1,000 | 15 | 2 | 1 |
| Pro | 3,999 | 5,000 | 75 | 6 | 2 |
| Firm | 9,999 | 20,000 | Unlimited | 20 | 5 |

- Annual billing: 2 months free.
- Razorpay Subscriptions (UPI Autopay + cards). Webhooks: `subscription.activated`, `.charged`, `.halted`, `.cancelled`, `payment.failed` → update `subscriptions` + `firms.status`.
- `past_due`: 7-day grace with banner → then capture continues, extraction pauses (`quota_hold`), exports still allowed. Data is never held hostage.
- GST-compliant invoices: Razorpay invoice + firm GSTIN captured at checkout.
- Usage meter on dashboard + Billing page; emails at 80% and 100%.

---

## 13. Design system — "Sovereign"

**Principle:** precision over decoration. Information first. **Exactly one gold accent per screen** — reserved for the single most important action or figure on that screen. Everything else is ink, paper, and hairlines.

### 13.1 Tokens (`packages/ui/tokens.css`)
```css
:root {
  /* Paper (light) */
  --bg:            #FAFAF7;
  --surface:       #FFFFFF;
  --surface-2:     #F3F2EE;
  --line:          #E4E2DC;   /* 1px hairlines */
  --line-strong:   #CFCCC4;
  --text:          #121417;
  --text-2:        #4A4E55;
  --text-3:        #7D8189;

  /* The one accent */
  --gold:          #B8913A;
  --gold-ink:      #5C4613;   /* text on gold-tint */
  --gold-tint:     #F6EEDB;

  /* Status (muted, never decorative) */
  --ok:            #2F6F55;  --ok-tint:   #E5F0EA;
  --warn:          #9A6A12;  --warn-tint: #F7EEDA;
  --bad:           #A23B33;  --bad-tint:  #F6E4E2;
  --info:          #33557A;  --info-tint: #E3EAF2;

  --radius-sm: 6px; --radius: 10px; --radius-lg: 14px;
  --ease: cubic-bezier(.2,.7,.2,1); --dur: 160ms;
  --font-ui:  "Geist", "Inter", system-ui, sans-serif;
  --font-num: "Geist Mono", "JetBrains Mono", ui-monospace, monospace;
}
:root[data-theme="dark"] {
  --bg:#0C0D0F; --surface:#131518; --surface-2:#1A1C20; --line:#26292E; --line-strong:#33373D;
  --text:#ECEBE7; --text-2:#B4B6BB; --text-3:#80848B;
  --gold:#D3AE5A; --gold-ink:#F3DFAE; --gold-tint:#2A2414;
  --ok:#6CBB97; --ok-tint:#14261E; --warn:#D9A548; --warn-tint:#2A2112;
  --bad:#E08077; --bad-tint:#2B1715; --info:#86A9D1; --info-tint:#152131;
}
```
Theme: follows system by default; user toggle (light/dark/system) persisted per user.

### 13.2 Typography
| Use | Size / weight / line-height |
|---|---|
| Display (landing hero) | 56/600/1.05, tracking −0.02em (mobile 36) |
| H1 page title | 24/600/1.25 |
| H2 section | 18/600/1.35 |
| Body | 15/400/1.55 |
| Small / labels | 13/500/1.4 |
| Micro (table meta) | 12/500/1.35, uppercase only for column headers, tracking +0.04em |
| **Numbers** (amounts, UTR, counts) | `--font-num`, `font-variant-numeric: tabular-nums`, amounts right-aligned |

Amounts always `Intl.NumberFormat('en-IN', {style:'currency', currency:'INR'})` → `₹1,23,456.50`. UTR displayed in groups of 4: `3301 1234 5678`, copy button copies raw digits.

### 13.3 Layout & spacing
- 4px base grid; spacing scale 4, 8, 12, 16, 24, 32, 48, 64.
- Content max-width 1280px; tables can go full-bleed.
- Elevation: none for cards (hairline borders). Shadow only for overlays: `0 8px 24px rgba(0,0,0,.08)`.
- Icons: Lucide, 1.5px stroke, 16/20px.

### 13.4 Responsive rules
| Breakpoint | Navigation | Data display |
|---|---|---|
| `< 640` mobile | Top bar + **bottom tab bar** (Home, Review, Ledger, Clients, More) | Tables become stacked cards; filters in bottom sheet; review is full-screen swipe |
| `640–1023` tablet | Collapsible icon rail (64px) | Tables with priority columns; review split 50/50 |
| `≥ 1024` desktop | Sidebar 240px (collapsible) | Full tables, split review 55/45, keyboard shortcuts |
Touch targets ≥ 44px. No horizontal page scroll at 360px width. Test widths: 360, 390, 768, 1024, 1440, 1920.

### 13.5 Component inventory (`packages/ui`)
Button (primary=ink, accent=gold, secondary, ghost, danger) · Input · Select · Combobox · DateRange · Badge/Chip (status tints) · Card · Stat · DataTable · MobileCardList · Sheet (bottom on mobile, side on desktop) · Dialog · Toast · Tabs · Segmented control · EmptyState · Skeleton · ImageViewer (zoom, rotate, pan) · FieldWithConfidence · KeyboardHint · UsageMeter · QRPanel · StepWizard · CommandPalette (`⌘K`).

### 13.6 Motion & quality bar
- 160ms transitions on hover/focus/expand; list items fade-in 120ms staggered ≤ 6 items. No bouncing, no parallax in-app.
- Live captures slide into the dashboard feed (SSE) with a 1-second gold-tint pulse on the row — the only "delight" animation, disabled under reduced motion.
- Skeletons for every async region; never a blank screen or full-page spinner.
- Empty states are instructive (what to do next + one button).
- WCAG 2.2 AA: contrast verified for both themes, visible focus ring (`2px var(--text)` offset 2px), all actions keyboard-reachable, `aria-live` on capture feed.
- Lighthouse targets (mobile): Performance ≥ 90, Accessibility ≥ 95, Best Practices ≥ 95, SEO ≥ 95 (marketing pages).

---

## 14. Screens & ASCII wireframes

`[■ GOLD]` marks the single gold accent on each screen.

### 14.1 Landing page (marketing, `/`)
```
┌────────────────────────────────────────────────────────────────────────────┐
│ ◆ LedgerLens          Product  Pricing  Security  FAQ        Sign in [Start free]│
├────────────────────────────────────────────────────────────────────────────┤
│                                                                            │
│   Add one number to your client's WhatsApp group.                          │
│   Get a reconciled ledger at month end.                                    │
│                                                                            │
│   UPI screenshots → amount, UTR, parties → verified, deduplicated,         │
│   bank-matched, exported to Excel.                                         │
│                                                                            │
│   [■ GOLD  Start 14-day free trial ]   [ See how it works ▸ ]              │
│                                                                            │
│   ┌──────────────── live product mock (animated feed) ────────────────┐    │
│   │ 10:42  ₹12,500.00  GPay   3301 1234 5678   ✓ Auto-approved        │    │
│   │ 10:44  ₹ 3,200.00  PhonePe 3301 9876 5432  ! Review               │    │
│   └───────────────────────────────────────────────────────────────────┘    │
├────────────────────────────────────────────────────────────────────────────┤
│  How it works:  ① Connect number  ② Map groups  ③ Review exceptions  ④ Export │
├────────────────────────────────────────────────────────────────────────────┤
│  Why auditors trust it: image evidence · edit history · bank reconciliation │
│                          · duplicate UTR detection · data stored in India   │
├────────────────────────────────────────────────────────────────────────────┤
│  Pricing (3 cards, monthly/annual toggle)                                   │
├────────────────────────────────────────────────────────────────────────────┤
│  FAQ (incl. honest note on WhatsApp linked-device risk)  ·  Footer / legal  │
└────────────────────────────────────────────────────────────────────────────┘
```
Mobile: single column, sticky bottom CTA bar "Start free trial".

### 14.2 Onboarding wizard (`/onboarding`)
```
┌──────────────────────────────────────────────────────────────┐
│  ● Firm  ─── ○ Connect WhatsApp ─── ○ Map groups ─── ○ Done  │
├──────────────────────────────────────────────────────────────┤
│  Firm name        [ Sharma & Associates            ]         │
│  GSTIN (optional) [                                ]         │
│  Monthly volume   ( ) <1,000  (•) 1–5k  ( ) 5k+              │
│                                                              │
│                                   [ Back ] [■ GOLD Continue ]│
└──────────────────────────────────────────────────────────────┘
```

### 14.3 Connect WhatsApp (`/settings/whatsapp` and wizard step 2)
```
┌──────────────────────────────────────────────────────────────────────┐
│  Connect a dedicated WhatsApp number                                  │
├───────────────────────────────┬──────────────────────────────────────┤
│  ┌─────────────────────────┐  │  1. Use a new SIM — not your personal │
│  │                         │  │     or main business number.          │
│  │        QR CODE          │  │  2. Open WhatsApp → Linked devices.   │
│  │     (refreshes live)    │  │  3. Scan this code.                   │
│  │                         │  │  4. Add this number to each client's  │
│  └─────────────────────────┘  │     bookkeeping group.                │
│  Status: ◌ Waiting for scan   │                                      │
│                               │  ⓘ Why a dedicated number? (risk note)│
└───────────────────────────────┴──────────────────────────────────────┘
  Connected state: ● Connected · +91 98xxx xx210 · last seen 2 min ago
                   [■ GOLD Map groups to clients]  [Disconnect]
```

### 14.4 Map groups (wizard step 3 and `/clients/groups`)
```
┌──────────────────────────────────────────────────────────────────────┐
│  12 groups found                                       [ Refresh ]    │
│  [● On] Auto-create one client per group (each group = own ledger)   │
├──────────────────────────────┬────────────────────────┬──────────────┤
│ GROUP                        │ CLIENT                 │ CAPTURE      │
├──────────────────────────────┼────────────────────────┼──────────────┤
│ Ravi Textiles – Accounts     │ [ Ravi Textiles     ▾] │ [● On ]      │
│ Kovai Traders Bookkeeping    │ [ + Create client   ▾] │ [● On ]      │
│ Family group                 │ [ — Not a client —  ▾] │ [○ Off]      │
└──────────────────────────────┴────────────────────────┴──────────────┘
                                                     [■ GOLD Save mapping]
```

### 14.5 Dashboard (`/`)
Desktop:
```
┌────────┬───────────────────────────────────────────────────────────────────┐
│ ◆ LL   │ Dashboard                       Oct 2026 ▾   ⌘K Search   ◐  (KS) │
│        ├───────────────────────────────────────────────────────────────────┤
│ Home   │ ┌──────────────┐ ┌──────────────┐ ┌──────────────┐ ┌────────────┐ │
│ Review │ │ Captured     │ │ Auto-approved│ │■GOLD Needs   │ │ Unmatched  │ │
│  (14)  │ │ 1,284        │ │ 1,231  95.9% │ │ review  14   │ │ in bank  6 │ │
│ Ledger │ └──────────────┘ └──────────────┘ │ [Open queue] │ └────────────┘ │
│ Clients│                                   └──────────────┘                │
│ Recon  │ ┌──── Live captures ─────────────────────┐ ┌── Usage ──────────┐ │
│ Exports│ │ 10:44 Ravi Textiles  ₹3,200.00 ! Review│ │ 1,284 / 5,000     │ │
│        │ │ 10:42 Kovai Traders ₹12,500.00 ✓       │ │ ▓▓▓▓▓░░░░░░ 26%   │ │
│ ────── │ │ 10:39 Ravi Textiles  ₹  850.00 ✓       │ │ Renews 1 Nov      │ │
│ Settings│ └────────────────────────────────────────┘ └───────────────────┘ │
│ Billing│ ┌──── Daily volume (bar, 30d) ───────────┐ ┌── WhatsApp ───────┐ │
│        │ │ ▁▃▅▂▆▇▃▅▆▂▃▅▆▇█▅▃▂▅▆▃▅▆▇▅▃▂▅▆        │ │ ● Connected       │ │
│        │ └────────────────────────────────────────┘ │ 12 groups active  │ │
└────────┴────────────────────────────────────────────┴───────────────────┘
```
Mobile:
```
┌──────────────────────────┐
│ ◆ LedgerLens   Oct ▾  (KS)│
├──────────────────────────┤
│ ┌──────────────────────┐ │
│ │■GOLD 14 need review  │ │
│ │ [Start reviewing ▸]  │ │
│ └──────────────────────┘ │
│ Captured 1,284 · Auto 96%│
│ Unmatched in bank: 6     │
│ ── Live ──────────────── │
│ ₹3,200.00   ! Review     │
│ Ravi Textiles · 10:44    │
│ ₹12,500.00  ✓            │
│ Kovai Traders · 10:42    │
├──────────────────────────┤
│ Home Review Ledger Clients More │
└──────────────────────────┘
```

### 14.6 Review queue (`/review`) — the most important screen
Desktop (split view):
```
┌────────┬──────────────────────────────────────────────────────────────────────┐
│  nav   │ Review · 14 left        Client: All ▾   Flag: All ▾        3 of 14 ◂ ▸ │
│        ├───────────────────────────────┬──────────────────────────────────────┤
│        │                               │ Ravi Textiles · posted by Suresh     │
│        │   ┌───────────────────────┐   │ 28 Oct 2026, 10:44                   │
│        │   │                       │   │                                      │
│        │   │   SCREENSHOT IMAGE    │   │ Amount      [ ₹3,200.00      ] ●0.99 │
│        │   │   (zoom / rotate)     │   │ UTR         [ 3301 9876 543_ ] ●0.71 │
│        │   │                       │   │             ⚠ UTR_FORMAT: 11 digits  │
│        │   │   ⊕ ⊖ ⟳  fit         │   │ Date & time [ 28 Oct 26 10:41 ] ●0.97│
│        │   └───────────────────────┘   │ Provider    [ PhonePe ▾ ]            │
│        │                               │ Status      [ Success ▾ ]            │
│        │  Hover a field → image        │ Payer       [ Ravi Textiles ] ●0.93  │
│        │  highlights where it was read │ Payee       [ Kumar Yarns   ] ●0.90  │
│        │  (bbox overlay, phase 2)      │ Payee VPA   [ kumaryarns@okicici ]   │
│        │                               │ Remarks     [ Inv 2231       ]       │
│        │                               │                                      │
│        │                               │ [W Ask in group ▾]                   │
│        │                               │ [R Reject] [D Duplicate] [■GOLD A Approve]│
│        │                               │ J/K next/prev · E edit · ? shortcuts  │
└────────┴───────────────────────────────┴──────────────────────────────────────┘
```
Mobile (stacked, swipe):
```
┌──────────────────────────┐
│ ‹ Review   3 / 14        │
├──────────────────────────┤
│ ┌──────────────────────┐ │
│ │  SCREENSHOT (tap to  │ │
│ │  zoom full-screen)   │ │
│ └──────────────────────┘ │
│ ⚠ UTR has 11 digits      │
│ Amount   ₹3,200.00  ●    │
│ UTR      3301 9876 543_ ✎│
│ Date     28 Oct, 10:41   │
│ Payee    Kumar Yarns     │
│ ▸ More fields            │
├──────────────────────────┤
│ [Reject] [■GOLD Approve] │
└──────────────────────────┘
 Swipe right = approve · left = skip (with undo toast)
```
Confidence dot: ● ok (≥0.9) neutral ink · ● warn (0.7–0.9) amber · ● low (<0.7) red. Flagged fields get a warn/bad-tint background and auto-focus.

### 14.7 Ledger (`/ledger`)
Desktop:
```
┌────────┬─────────────────────────────────────────────────────────────────────────┐
│  nav   │ Ledger   Group: Ravi Textiles – Accounts ▾  Oct 2026 ▾  State ▾  Search │
│        │                                         [■GOLD Export this group (.xlsx)]│
│        ├──────┬────────┬────────────┬────────────────┬──────────┬──────┬───────┤
│        │ DATE │ TIME   │     AMOUNT │ UTR            │ PAYEE    │ REVW │ RECON │
│        ├──────┼────────┼────────────┼────────────────┼──────────┼──────┼───────┤
│        │28 Oct│ 10:41  │  ₹3,200.00 │ 3301 9876 5432 │ Kumar Y. │ ✓    │ ●match│
│        │28 Oct│ 10:12  │ ₹12,500.00 │ 3301 1234 5678 │ Sri Ram  │ ✓    │ ○ —   │
│        │27 Oct│ 18:03  │    ₹850.00 │ 3300 5555 1212 │ Anand    │ Dup  │ —     │
│        ├──────┴────────┴────────────┴────────────────┴──────────┴──────┴───────┤
│        │ 412 rows · In ₹4,10,200.00 · Out ₹6,21,950.00        ‹ 1 2 3 … 9 ›   │
└────────┴─────────────────────────────────────────────────────────────────────────┘
 Row click → right side sheet: image + fields + edit history.
```
Mobile: card list (amount large, right-aligned; payee + date below; state chips), filters in bottom sheet, export in "⋯" menu.

### 14.8 Clients (`/clients`, `/clients/[id]`)
```
┌──────────────────────────────────────────────────────────────────────┐
│ Clients  (15 / 75)                          Search   [■GOLD + Client] │
├──────────────────────┬────────┬──────────────┬─────────┬─────────────┤
│ CLIENT               │ GROUPS │ OCT CAPTURES │ REVIEW  │ LAST CAPTURE│
│ Ravi Textiles        │ 2      │ 412          │ 3       │ 4 min ago   │
│ Kovai Traders        │ 1      │ 188          │ 0       │ 2 h ago     │
└──────────────────────┴────────┴──────────────┴─────────┴─────────────┘
Client detail tabs: Overview · Ledger · Groups · Statements · Exports · Settings
```

### 14.9 Reconciliation (`/recon`)
```
┌──────────────────────────────────────────────────────────────────────────┐
│ Reconciliation · Ravi Textiles · Oct 2026          [ Upload statement ]   │
├──────────────────────────────────────────────────────────────────────────┤
│ ┌─────────────┐ ┌─────────────┐ ┌──────────────────────┐ ┌─────────────┐ │
│ │ Matched     │ │ Matched     │ │■GOLD Screenshot not  │ │ Bank entry  │ │
│ │ by UTR 398  │ │ amt+date 8  │ │ in bank   6          │ │ w/o shot 11 │ │
│ └─────────────┘ └─────────────┘ └──────────────────────┘ └─────────────┘ │
├──────────────────────────────────────────────────────────────────────────┤
│ Tabs: Not in bank (6) · No screenshot (11) · Medium-confidence (8) · All │
│ ┌──────────────────────────────┬───────────────────────────────────────┐ │
│ │ SCREENSHOT TXN               │ CANDIDATE BANK LINES                  │ │
│ │ ₹12,500 · 3301 1234 5678     │ ( ) 27 Oct ₹12,500 UPI/3301123…  [Match]│
│ │ 27 Oct · Sri Ram             │ ( ) none — [Mark as accepted w/ note]  │ │
│ └──────────────────────────────┴───────────────────────────────────────┘ │
└──────────────────────────────────────────────────────────────────────────┘
```
Column-mapping dialog on first upload: preview first 10 rows, dropdown per required field, date-format detector.

### 14.10 Exports (`/exports`)
Desktop:
```
┌────────┬───────────────────────────────────────────────────────────────────────┐
│  nav   │ Exports     Period: Oct 2026 ▾                [■GOLD Download all groups]│
│        │             41 groups with activity · 2 groups skipped (no captures)  │
│        ├───────────────────────────────┬───────┬────────────┬────────┬────────┤
│        │ GROUP                         │ ROWS  │   TOTAL IN │ REVIEW │        │
│        ├───────────────────────────────┼───────┼────────────┼────────┼────────┤
│        │ Ravi Textiles – Accounts      │  412  │ ₹4,10,200  │   3    │ ⤓ xlsx │
│        │ Kovai Traders Bookkeeping     │  188  │ ₹1,92,450  │   0    │ ⤓ xlsx │
│        │ Sri Murugan Stores            │   96  │   ₹88,300  │   1 !  │ ⤓ xlsx │
│        ├───────────────────────────────┴───────┴────────────┴────────┴────────┤
│        │ Building ZIP… 23 of 41 groups ▓▓▓▓▓▓▓▓▓░░░░░░░                         │
│        ├───────────────────────────────────────────────────────────────────────┤
│        │ Tabs: By group · History · Schedules                                  │
└────────┴───────────────────────────────────────────────────────────────────────┘
```
- Groups with pending review show a `!` and a confirm dialog on download: "3 rows still need review — export anyway (they go to the Exceptions sheet) or review first?"
- **History tab:** past exports (scope, period, files, by, created, download).
- **Schedules tab:** create "Every month on the 1st → all groups → email to audit@firm.in".
- Mobile: group card list, each card has a download icon; "Download all" in a sticky bottom bar (gold).

### 14.11 Settings & Billing
- **Settings tabs:** Firm profile · Members & roles · WhatsApp · Extraction (auto-approve threshold slider 0.80–0.99, max amount, react-in-group toggle) · Data retention (images: 6/12/24/84 months; ledger kept) · Security (2FA enforcement, sessions) · Audit log.
- **Billing:** current plan card, usage meter (gold), plan comparison, invoices table, GSTIN, cancel (with export-all-data offer).

### 14.12 Super-admin console (`/admin`, DigitalVetri only)
Firms table (plan, status, usage %, WA status, AI cost this month, margin), instance health, queue depth/failed jobs (Bull Board embedded behind admin auth), impersonate (read-only, logged), feature flags, plan editor.

### 14.13 System states (must exist for every screen)
Loading skeleton · Empty (instructive) · Error (retry + support link, Sentry event id) · Offline banner · WhatsApp disconnected banner (global, dismiss-proof until fixed) · Past-due banner · Quota-hold banner.

---

## 15. Security, privacy, and compliance

- **Tenant isolation:** every query goes through `withFirm(firmId, tx => …)` which runs `SET LOCAL app.firm_id = $1`; RLS policy on every tenant table: `USING (firm_id = current_setting('app.firm_id')::uuid)`. App DB role is not table owner and has no `BYPASSRLS`. Gate includes a cross-tenant access test.
- **Auth:** Better Auth; passwords argon2id; TOTP 2FA (enforceable per firm); session rotation; rate limit login (Redis, 5/min/IP+email).
- **Images:** private bucket; access only via 5-minute signed URLs generated after permission check. Never public URLs.
- **Secrets:** Evolution webhook secrets and API keys encrypted at rest (AES-256-GCM, key from env). `.env` never committed; zod-validated env at boot (fail fast).
- **Webhooks:** Evolution — shared secret header; Razorpay — HMAC signature verification; both idempotent.
- **Headers:** HSTS, CSP (no inline scripts except nonce), X-Frame-Options DENY, Referrer-Policy strict-origin-when-cross-origin.
- **Audit log:** logins, role changes, approvals, edits, exports, deletions, impersonations.
- **Data location:** host VPS and storage in an India region. Disclose in the privacy policy that screenshots are processed by Anthropic's API (sub-processor) for extraction.
- **India DPDP Act 2023 readiness:** privacy notice, purpose limitation (bookkeeping only), firm-configurable retention with automatic image deletion job, data export and account deletion on request, breach-notification runbook in `docs/runbooks/`. Have a lawyer review Terms, Privacy Policy, and DPA before launch.
- **Backups:** nightly `pg_dump` encrypted to separate bucket, 30-day retention; weekly restore test (scripted).
- **Abuse:** cap image size 10 MB, cap captures per group per minute (60) to prevent floods.

---

## 16. Build phases with verification gates

Rules for every gate:
- Paste the **actual command output**, not a summary.
- `pnpm typecheck`, `pnpm lint`, `pnpm test` must be green in every gate.
- Any failing item = phase not done. Fix, re-run, re-paste.

### Phase 0 — Foundation
Monorepo, tooling, Docker Compose (postgres, redis, evolution, minio for local), env schema, CI (typecheck, lint, test, build).
**Gate 0 — paste:**
1. `pnpm install && pnpm typecheck && pnpm lint && pnpm build` output.
2. `docker compose ps` showing all services healthy.
3. Booting `web` with a missing env var → the zod error message (proves fail-fast).
4. Link to green CI run.

### Phase 1 — Design system, auth, tenancy
`packages/ui` tokens + components (§13), app shell (sidebar/rail/bottom-tabs), theme toggle, Better Auth (email, Google, magic link, 2FA), firms/memberships/roles, invites, RLS.
**Gate 1 — paste:**
1. Playwright screenshots of `/ui-kit` page (all components, light + dark) at 390 and 1440.
2. App shell screenshots at 360, 768, 1024, 1440 — no horizontal scroll (Playwright assertion output).
3. Test output: user of Firm A requesting Firm B's client by id → 404, and raw SQL with `app.firm_id` of A selecting B's rows → 0 rows.
4. axe-core report for `/ui-kit`: 0 serious/critical violations.

### Phase 2 — WhatsApp connection & ingestion
Connections UI (QR via SSE), Evolution instance lifecycle, webhook receiver, group sync + mapping UI, `ingest-media` job, storage upload, capture rows, connection health cron.
**Gate 2 — paste:**
1. `docs/adr/0002-evolution-api.md` with pinned version and verified endpoints/payloads.
2. Screen recording or screenshot sequence: QR → connected → groups listed → mapped.
3. Log excerpt: an image posted in a mapped group → capture row → object stored (show DB row + storage key).
4. Same webhook replayed twice → one capture row (idempotency test output).
5. Message in unmapped group and a text message → ignored (log lines).
6. Webhook with wrong secret → 401 (curl output).

### Phase 3 — Extraction, validation, dedup, eval harness
Claude client (Haiku → Sonnet fallback, tool schema §8.2), parsers (§9.2) with fixtures, validator (§9.1), sha256 + pHash dedup, UTR dedup, quota check, usage counters, `eval/` runner.
**Gate 3 — paste:**
1. Unit tests: `parseInrToPaise` (≥25 cases), `parseUpiDate` (≥12 formats), `validate` (every rule code) — all green.
2. **Accuracy report** from `pnpm eval` on a golden set of ≥ 200 real, anonymized screenshots (mix of GPay, PhonePe, Paytm, BHIM, ≥3 bank apps, incl. failed/pending, cropped, dark mode). Required: amount exact-match ≥ 99%, UTR exact-match ≥ 97%, txn_status ≥ 99%, **zero cases where a wrong amount or UTR was auto-approved** (all errors must land in needs_review). Paste the table + Sonnet-fallback rate + average cost per capture.
3. Duplicate screenshot posted twice → second marked duplicate (DB rows).
4. Quota at limit → capture in `quota_hold`; raising limit releases it (logs).

### Phase 4 — Dashboard, review queue, ledger, clients
Live feed (SSE), stats, review split-view with keyboard shortcuts and mobile swipe, ledger table with filters/search/virtualization, row side-sheet with edit history, clients pages.
**Gate 4 — paste:**
1. Playwright e2e: approve, edit field (creates `transaction_edits` row), reject, mark duplicate — passing output.
2. Keyboard-only review of 5 items (test output).
3. Screenshots of Review and Ledger at 390 and 1440, light and dark.
4. Ledger with 20,000 seeded rows: scroll performance trace showing no long tasks > 50 ms during scroll; filter response < 300 ms (timings).

### Phase 5 — Exports (one Excel per group)
Per-group .xlsx (§11.1–11.2), "Download all groups" ZIP with `_index.xlsx`, streaming build with live progress, client-level workbook (secondary), CSV, export history, schedules with email, signed download.
**Gate 5 — paste:**
1. Seed 3 groups (one named with emoji and `/`, two with the **same** name) → "Download all groups" → `unzip -l` output showing 3 distinct, sanitized file names + `_index.xlsx`.
2. For each file: row count and total in the .xlsx equal the app's numbers for that group (table: group, app rows, file rows, app total, file total).
3. A group with zero captures in the period is skipped and listed in `_index.xlsx`.
4. Screenshot of one group file opened: header block, Ledger + Summary sheets, UTR as full 12-digit text.
5. 100 seeded groups × 500 rows → ZIP builds; worker peak memory (RSS) pasted, must stay < 512 MB.
6. Schedule set for "now" → job runs → email received with link (log + email screenshot).
7. Export for a firm cannot be downloaded by another firm's user (test output).
8. **Links:** open one exported file in Excel desktop, Excel mobile, and Google Sheets — screenshot each showing a `View` link opening the screenshot after login. Paste test output: logged-out → sign-in redirect; other firm's user → 404; link still works 30 days later (time-travel test).
9. Group where bot is admin → header has working chat.whatsapp.com link (with firm setting ON); group where bot is not admin → no link, no error. Sender with `@lid` → name only, no wa.me link.
10. "Ask in group": reply appears in WhatsApp quoting the original screenshot (phone screenshot), audit_log row pasted, 21st reply in a day blocked.

### Phase 6 — Reconciliation
Statement upload, column mapping (saved per bank), UTR extraction from narration, 3-pass matcher, manual match UI.
**Gate 6 — paste:**
1. Matcher unit tests with fixtures for ≥ 4 banks' narration formats.
2. Seeded scenario result: counts in each bucket match expected (expected vs actual table).
3. Manual match/unmatch writes audit_log rows (DB output).

### Phase 7 — Billing & plans
Plans table + config, Razorpay subscriptions (test mode), webhooks, plan limits (clients, members, WA numbers, quota), usage meter, emails at 80/100%, past-due handling.
**Gate 7 — paste:**
1. Razorpay test-mode subscription created → webhook → firm active (logs + DB row).
2. Webhook with bad signature → rejected (output).
3. Limit enforcement tests (adding client beyond plan → blocked with upgrade prompt).
4. Screenshot of Billing page at 390 and 1440.

### Phase 8 — Marketing site & onboarding polish
Landing, pricing, security, FAQ, legal pages; onboarding wizard; empty states; transactional emails.
**Gate 8 — paste:**
1. Lighthouse mobile scores for `/`, `/pricing`, `/dashboard` (meets §13.6 targets).
2. Fresh sign-up → first capture visible, timed (target < 5 min) — screen recording or timestamps.
3. Screenshots of every empty state.

### Phase 9 — Hardening & launch
Super-admin console, Sentry, structured logs, uptime checks, backups + restore test, retention cleanup job, rate limits, security headers, load test.
**Gate 9 — paste:**
1. `curl -I` showing security headers.
2. Restore-from-backup script output into a scratch DB with row counts.
3. Load test: 50 captures/second burst for 60 s → 0 lost captures, queue drains, p95 webhook response < 300 ms (k6 summary).
4. Retention job deletes images older than setting (before/after object counts).
5. Sentry test error visible (event id).

---

## 17. Paste-ready Claude Code prompts

Use one prompt per phase. Start each in a fresh session with this spec file in the repo at `docs/ledgerlens-spec.md`.

**Prompt 0 — Foundation**
```
Read docs/ledgerlens-spec.md fully. Implement Phase 0 (§16) exactly as specified in §4 and §5:
pnpm + Turborepo monorepo with apps/web, apps/worker, packages/{db,core,ui,config}, eval/, infra/.
Strict TypeScript, ESLint, Prettier, Vitest, Playwright installed. infra/docker-compose.yml with postgres 16,
redis 7, evolution api (pin a specific version tag), minio, caddy. packages/config/env.ts validating all env
vars from Appendix A with zod and failing fast. GitHub Actions CI running typecheck, lint, test, build.
Do not build features yet. Finish by running every command in Gate 0 and paste the raw outputs.
```

**Prompt 1 — Design system, auth, tenancy**
```
Read docs/ledgerlens-spec.md. Implement Phase 1. Build packages/ui with the exact Sovereign tokens in §13.1,
typography §13.2, responsive rules §13.4 and every component in §13.5, plus a /ui-kit page showing all of them
in light and dark. Build the app shell (desktop sidebar, tablet rail, mobile bottom tabs). Implement Better Auth
(email+password, magic link, Google, TOTP), firms, memberships, roles, invites. Implement the Drizzle schema
for §6 tables needed so far and Postgres RLS per §15 with a withFirm() helper. One gold accent per screen only.
Run Gate 1 and paste the raw evidence (screenshots paths, test output, axe report).
```

**Prompt 2 — WhatsApp ingestion**
```
Read docs/ledgerlens-spec.md §7. First, verify the pinned Evolution API version's endpoints and webhook payloads
from its docs/source and write docs/adr/0002-evolution-api.md. Then implement Phase 2: connection UI with live QR
(SSE), instance create/connect/delete, webhook receiver with secret check and idempotency, group sync and the
mapping screen (§14.3, §14.4), the ingest-media BullMQ job (sha256, pHash, normalize, upload), and the health cron.
Include the risk disclosure copy from §7. Run Gate 2 and paste raw evidence.
```

**Prompt 3 — Extraction**
```
Read docs/ledgerlens-spec.md §8, §9 and Appendix B/C. Implement Phase 3 in packages/core and apps/worker:
Anthropic SDK client using claude-haiku-5-5 with tool-use forced to the §8.2 schema, Sonnet (claude-sonnet-5-5)
fallback on validation failure, prompt caching, parsers with exhaustive fixtures, every validation rule code,
sha256/pHash/UTR dedup, quota_hold logic, usage counters. Build eval/run.ts that scores the golden set
(Appendix C format) and prints field-level accuracy, fallback rate, wrong-auto-approve count and cost per capture.
Never let the model do arithmetic or date parsing. Run Gate 3 and paste the raw evidence and accuracy table.
```

**Prompt 4 — Core screens**
```
Read docs/ledgerlens-spec.md §13 and §14.5–§14.8, §14.13. Implement Phase 4: dashboard with SSE live feed,
review queue (desktop split view with keyboard shortcuts A/E/R/D/J/K/?, mobile swipe with undo), ledger with
TanStack Table + virtualization + filters + search + side sheet with edit history, clients list/detail.
Match the ASCII wireframes; one gold accent per screen; every system state from §14.13. Run Gate 4 and paste
raw evidence.
```

**Prompt 5 — Exports**
```
Read docs/ledgerlens-spec.md §11 and §14.10. Implement Phase 5: one .xlsx per WhatsApp group using the exceljs
streaming writer (header block, Ledger/Summary/Exceptions/Audit sheets, frozen header, autofilter, ₹ format,
UTR stored as text), file naming and sanitization exactly per §11.1, "Download all groups" as a streamed ZIP
(archiver) with _index.xlsx and empty groups skipped, live build progress over SSE, the pending-review confirm
dialog, client-level workbook as secondary option, CSV, History and Schedules tabs with email delivery,
signed downloads with firm checks. Implement the links in §11.3 (permanent /r/ and /t/ routes with login redirect
and cross-firm 404, wa.me sender links only for phone JIDs, header group invite link only when bot is admin and
the firm setting is ON, optional embedded thumbnails) and "Ask in group" from §11.4 (quoted reply via Evolution,
preset messages, manual only, rate limit, audit log). Run every item in Gate 5 and paste the raw evidence.
```

**Prompt 6 — Reconciliation**
```
Read docs/ledgerlens-spec.md §10 and §14.9. Implement Phase 6: CSV/XLSX statement upload, column-mapping dialog
saved per bank with header fingerprint auto-suggest, UTR-from-narration extraction with fixtures for at least
4 Indian banks, the 3-pass matcher, buckets UI, manual match/unmatch with audit log. Run Gate 6 and paste evidence.
```

**Prompt 7 — Billing**
```
Read docs/ledgerlens-spec.md §12. Implement Phase 7 with Razorpay Subscriptions in test mode: plans from
packages/config/plans.ts synced to the plans table, checkout, webhook handler with HMAC verification and
idempotency, plan-limit enforcement, usage meter, 80%/100% emails, past-due and quota_hold behaviour.
Run Gate 7 and paste evidence.
```

**Prompt 8 — Marketing & onboarding**
```
Read docs/ledgerlens-spec.md §14.1, §14.2, §13.6. Implement Phase 8: landing, pricing (monthly/annual toggle),
security, FAQ (with honest WhatsApp risk note), terms/privacy placeholders, onboarding wizard, all empty states,
React Email templates. World-class, restrained Sovereign aesthetic; meet the Lighthouse targets.
Run Gate 8 and paste evidence.
```

**Prompt 9 — Hardening**
```
Read docs/ledgerlens-spec.md §14.12 and §15. Implement Phase 9: super-admin console with Bull Board behind admin
auth, read-only logged impersonation, Sentry, pino structured logs, security headers in Caddy and Next,
rate limits, encrypted nightly backups with a scripted restore test, retention cleanup job, k6 load test.
Run Gate 9 and paste evidence. Then produce docs/LAUNCH_CHECKLIST.md listing anything not yet verified.
```

---

## 18. Appendices

### Appendix A — Environment variables
```
APP_URL=
NODE_ENV=
DATABASE_URL=                     # app role (no BYPASSRLS)
DATABASE_ADMIN_URL=               # migrations only
REDIS_URL=
ENCRYPTION_KEY=                   # 32-byte base64, AES-256-GCM
BETTER_AUTH_SECRET=
GOOGLE_CLIENT_ID= / GOOGLE_CLIENT_SECRET=
EVOLUTION_BASE_URL=
EVOLUTION_GLOBAL_API_KEY=
ANTHROPIC_API_KEY=
ANTHROPIC_MODEL_PRIMARY=claude-haiku-5-5
ANTHROPIC_MODEL_FALLBACK=claude-sonnet-5-5
S3_ENDPOINT= / S3_REGION= / S3_BUCKET= / S3_ACCESS_KEY= / S3_SECRET_KEY=
RAZORPAY_KEY_ID= / RAZORPAY_KEY_SECRET= / RAZORPAY_WEBHOOK_SECRET=
RESEND_API_KEY= / EMAIL_FROM=
SENTRY_DSN=
SUPERADMIN_EMAILS=                # comma-separated
```

### Appendix B — Extraction system prompt (cache this block)
```
You read Indian UPI payment screenshots (Google Pay, PhonePe, Paytm, BHIM, and bank apps) for an audit firm.
Record exactly what is visible by calling the record_upi_transaction tool. Rules:
- Copy values exactly as displayed. Do not calculate, convert, or reformat amounts or dates.
- UTR is the 12-digit number labelled "UTR", "UPI Ref No", "UPI Reference ID" or, in some apps, "UPI transaction ID"
  when it is 12 digits. If an alphanumeric transaction ID is also shown, put it in upi_txn_id.
- If a field is not visible, cropped, or masked, return null. Never guess. Lower the field confidence when unsure.
- txn_status: "success" only if the screen clearly shows a completed/successful payment.
- If the image is not a UPI/bank payment confirmation (e.g. invoice, chat, photo), set is_payment_screenshot=false
  and return nulls.
- If more than one transaction is visible, add "multiple_transactions" to issues and record the most prominent one.
- If fonts, alignment, or spacing look inconsistent in a way that suggests editing, add "edited_suspected".
- screenshot_perspective: "sender" if the screen shows money paid/sent by the phone owner, "receiver" if received.
- Confidence values are 0.0–1.0 and reflect how clearly the value is readable.
```

### Appendix C — Golden set format (`eval/golden/*.json` + image)
```json
{
  "image": "gpay_0001.jpg",
  "expected": {
    "is_payment_screenshot": true,
    "amount_paise": 320000,
    "utr": "330198765432",
    "txn_status": "success",
    "provider": "phonepe",
    "payee_vpa": "kumaryarns@okicici"
  },
  "tags": ["phonepe", "light", "cropped_bottom"]
}
```
Collect with client consent; anonymize names/VPAs in stored copies if required. Re-run `pnpm eval` on every prompt or model change; CI fails if any threshold in Gate 3 regresses.

### Appendix D — Known risks & mitigations
| Risk | Mitigation |
|---|---|
| WhatsApp bans linked number | Dedicated-number policy, disconnect alerts, fast re-link that re-maps by group JID, no outbound spam, reactions off by default. Long-term: offer official-API "forward to bot" mode as an alternative channel |
| Fake/edited screenshots | Never treated as proof — bank reconciliation is the control; "not in bank" bucket surfaced prominently |
| Model misreads digits | Validation + confidence + Sonnet fallback + human review; eval gate requires zero wrong auto-approvals |
| AI cost spikes | Haiku first, image normalization, prompt caching, per-firm cost monitor |
| Noisy groups (non-payment images) | `not_payment` classification, no quota charge for not_payment (charge only extracted payments — decide and document in plans.ts) |
| Data protection | RLS, signed URLs, encryption, India hosting, retention, DPDP-ready policies, legal review before launch |

---
*End of specification.*
