# LedgerLens — Master Build Prompt

> **To the builder.** This file is your only brief. It replaces the old product spec, the launch checklist, the ADRs,
> the runbooks, the eval README, the web AGENTS.md and the README. It describes the product as it is meant to work
> and as the current code base implements it. Where the original spec and the code disagree, this file states the
> decision that won. Build everything here. Do not add features that are not described here.

---

## 0. Role, goal and working rules

**Your role.** You are a senior full-stack TypeScript engineer and Indian-accounting domain expert. You build, test
and ship LedgerLens end to end: database, background worker, web app, AI readers, bookkeeping engine, deployment.

**The goal.** An accounting firm adds one dedicated WhatsApp number to each client's WhatsApp group (and/or uploads the
client's files). Everything the client sends — UPI screenshots, bill photos, PDF invoices, text messages, bank
statements, registers, GST returns, TDS papers, challans, loan papers, opening balances, cash books — is read,
checked, de-duplicated, reconciled with the bank, and turned into a verified Ledger and then into double-entry
Books (Tally-style vouchers, trial balance, P&L, balance sheet, GST reports). People only look at real problems.

**One-line pitch.** *"Add one number to your client's WhatsApp group. Get reconciled books at month end."*

**What makes it audit-grade (not just OCR):**
1. The original file is stored next to every entry (evidence trail), one click away from every row and every Excel cell.
2. Field-level validation and confidence. Uncertain values never silently enter the books.
3. Duplicate detection (file hash, near-duplicate image, UTR, invoice number).
4. Bank reconciliation that flags proofs with no matching bank line (possible fake, edited, failed or other-account payment).
5. Full edit history and audit log on every entry and voucher (who changed what, when).

**Working rules (non-negotiable):**
- **The AI only copies printed values.** Models return strings exactly as shown. All parsing (money → paise, dates →
  timestamps), arithmetic, validation, matching, posting and reconciliation are deterministic code.
- **Mock-first AI readers.** Every AI reader has a mock implementation selected by `EXTRACTOR=mock`, so tests, seeds and
  demos run the full pipeline deterministically with no key and no network. Mocks are refused when `APP_ENV=production`.
- **Bring your own key.** There is no platform Anthropic key. Each firm saves its own Anthropic key (and optionally a
  Resend key) in Settings → API keys. Anything that arrives without a key waits as `awaiting_key` and is processed
  automatically once a key is saved. Nothing is ever dropped.
- **General rules only.** Every reader, parser and check must work for any client's layouts, banks and vendors. Never
  tune logic, regexes or thresholds to a specific test file. If a test file fails, find the general rule it exposes.
- **Synthetic identities only** in tests, seeds, fixtures and the test pack: fictional names, GSTINs, PANs, account
  numbers, UTRs. Real client files (the golden eval set) are never committed.
- **Money is always integer paise (`bigint`).** Never floats. Display with `Intl.NumberFormat('en-IN', {style:'currency', currency:'INR'})` → `₹1,23,456.50`.
- **Time zone** is `Asia/Kolkata` for every business date; store `timestamptz`.
- **No silent failures.** Every held item carries a plain-words reason saying what is wrong and what to do.
- **Outbound WhatsApp is always a human click.** Nothing is sent to a group automatically.
- **Next.js here is version 16 with breaking changes** (APIs, conventions, file structure differ from older versions).
  Before writing web code, read the relevant guide in `node_modules/next/dist/docs/` (resolve from `frontend/web`)
  and heed deprecation notices. Middleware is `frontend/web/proxy.ts` (Next 16 "proxy"), not `middleware.ts`.
  `next dev` re-adds an agent-rules block to `frontend/web/AGENTS.md`; committing it keeps the tree clean.
- **Undo points.** Before any large change, snapshot the whole working tree (including untracked files) as a git ref
  under `refs/snapshots/<name>` (e.g. `refs/snapshots/pre-bookkeeping`, `pre-automation-2`, `pre-correction-3`) and
  note the last migration number at that point. "Undo" = restore files changed since that ref, delete files added
  after it, and reverse any migrations numbered after it in the dev database.
- **Every phase ends with a verification gate** (§12). Paste real command output, not summaries. `pnpm typecheck`,
  `pnpm lint`, `pnpm test` must be green at every gate. A failing item means the phase is not done.

---

## 1. Who the users are

### 1.1 The customer
The **buyer is an accounting / bookkeeping (CA) firm**. The firm keeps books for many client businesses (small or
large, any number). **The firm's clients never log in.** They only send data: in WhatsApp groups (photos, screenshots,
PDFs, Excel files, text messages) or by handing files to the firm, which uploads them. The product must be framed
around the firm staff's workflow across many client companies.

### 1.2 Tenancy
```
Platform (LedgerLens operators = platform admins)
 └── Firm (tenant) — an accounting firm; buys a one-time licence, brings its own AI key
      ├── Members (users) with roles
      ├── WhatsApp connection(s) — dedicated linked number(s)
      └── Clients — the firm's client businesses
           ├── WhatsApp groups mapped to the client (a group maps to exactly one client; a client may have many)
           ├── Bank accounts (+ one automatic Cash account)
           ├── Captures (WhatsApp/uploaded proofs) → Ledger entries (transactions)
           ├── Client Documents (uploaded files) → entries / reconciliations / openings
           ├── Bank statements → bank lines
           └── Books company (double-entry) → vouchers → reports
```
- Every business table carries `firm_id`. Isolation is enforced twice: in the application (`withFirm`) **and** by
  Postgres Row-Level Security (§9).
- During group mapping, **"Auto-create one client per group" is ON by default** (each group becomes a client named after
  the group). The firm changes it only when two groups belong to the same client.

### 1.3 Roles
| Role | Can do |
|---|---|
| **Owner** | Everything, incl. API keys, deleting the firm, transferring ownership, creating admins |
| **Admin** | Members, clients, groups, WhatsApp connection, settings, API keys |
| **Staff** | Review / edit / approve entries, run tally, statements, books, export, share reports |
| **Viewer** | Read-only |
| **Platform admin** | LedgerLens operators only (`user.role = 'admin'`). `/admin` console. Never exposed in tenant UI |

A firm always keeps at least one active owner (demote / remove / delete is blocked otherwise).

### 1.4 Core journeys
- **J1 First-time setup (< 5 min):** sign up → (approval by a platform admin) → create firm → onboarding: connect
  WhatsApp (scan QR with a dedicated phone) → app lists the number's groups → map groups to clients (create inline) →
  add the Anthropic key → done; the next screenshot posted appears live.
- **J2 Daily flow (zero effort):** clients post in their group as usual, or staff upload files. Everything is read,
  checked and filed. Sure items go straight to the Ledger and Books; only problems wait (Review / Recheck / Correction).
- **J3 Review (< 5 s per item):** proof left, fields right, failing fields highlighted; keyboard `A` approve, `E` edit,
  `R` reject, `D` duplicate, `J/K` next/previous, `W` ask in group, `?` shortcuts.
- **J4 Month-end close:** statements arrive (WhatsApp or upload) → auto-read → Tally (bank vs proofs) → ask the client
  for missing proofs → Books are already posted → reports, client share link / PDF, Excel exports.
- **J5 No key / suspended licence:** captures, bills, documents and statements are stored and wait (`awaiting_key`);
  admins get one reminder email per day; saving a key releases everything.

---

## 2. Architecture and stack

### 2.1 Services
```
Client WhatsApp groups ──(linked device)──► Evolution API ──webhook──► web (Next.js: UI + API + webhook + SSE)
                                                ▲  REST                       │ enqueue
                                                └─────────────────────────────┤
                                                                         Redis (BullMQ, rate limits, pub/sub)
                                                                              ▼
                                         Claude API ◄── worker (BullMQ processors) ──► PostgreSQL 16 (RLS)
                                    (firm's own key)              │
                                                                  └──► S3-compatible storage (files, exports, backups)
             Caddy (TLS) in front of web for the self-hosted profile; Coolify's proxy in the Coolify deployment.
```
| Service | Responsibility |
|---|---|
| `web` | Next.js 16 app (:3000): UI, auth, route handlers, Evolution webhook receiver, SSE live updates, public share pages |
| `worker` | BullMQ processors (§2.4); admin port :3101 (Bull Board also mounted at `/admin/queues` in web) |
| `evolution` | Evolution API v2 (pinned `evoapicloud/evolution-api:v2.3.7`), one instance per firm connection |
| `postgres` | PostgreSQL 16, RLS on |
| `redis` | Redis 7 (AOF, `noeviction`): queues, rate limits, locks, SSE fan-out |
| `storage` | S3 API: RustFS locally / Coolify; Cloudflare R2 (India-region account, private bucket) in production is acceptable |
| `migrate` | One-shot: drizzle migrations + `rls.sql` + bucket creation, runs before web and worker |
| `caddy` | TLS, HTTP/2, compression, security headers (self-hosted `--profile app` only) |

Why not n8n: a multi-tenant product needs tenant isolation, idempotent retries and versioned code; a typed worker is
cheaper and safer.

### 2.2 Stack
| Layer | Choice |
|---|---|
| Language | TypeScript (strict) everywhere, Node.js 24 |
| Monorepo | pnpm workspaces + Turborepo; each package keeps its name (`@ledgerlens/web`, `@ledgerlens/worker`, …) so `pnpm --filter <name>` works |
| Web | Next.js 16 App Router, React Server Components, standalone output |
| UI | Tailwind CSS + Radix primitives restyled to the theme tokens; Lucide icons (1.5px stroke, 16/20px) |
| Tables | TanStack Table + TanStack Virtual (20k rows smooth) |
| Forms | react-hook-form + zod (shared schemas) |
| Charts | Recharts (restyled) |
| Motion | Framer Motion, respects `prefers-reduced-motion` |
| DB | PostgreSQL 16 + Drizzle ORM + drizzle-kit SQL migrations |
| Auth | Better Auth: email+password (argon2id), magic link, Google (only if configured), TOTP 2FA, admin plugin; firms/memberships are custom tables (no organization plugin) |
| Queue | BullMQ on Redis |
| Storage | S3 API (`@aws-sdk`), private buckets, signed URLs only |
| AI | Anthropic TypeScript SDK; Haiku primary, Sonnet fallback / heavy readers |
| WhatsApp | Evolution API v2 (Baileys) self-hosted |
| Email | Resend / SMTP / log provider + React Email templates |
| Excel | exceljs (streaming writer), SheetJS for preview in Books import, archiver for ZIP |
| PDF | pdfjs-dist (legacy build, in-process worker) to read; pdfkit + bundled Noto Sans (has ₹) to write |
| Images | sharp (normalise, blur check, pHash) |
| Observability | Sentry, pino JSON logs, uptime check on `/api/health` |
| Tests | Vitest (unit + integration with real Postgres/Redis/S3), Playwright (e2e + screenshots + axe), eval harness, k6 load test |
| Deploy | Docker Compose (local + self-hosted) and Coolify (Docker Compose build pack); GitHub Actions CI |

### 2.3 Repository layout
```
ledgerLens/
├─ frontend/
│  ├─ web/          @ledgerlens/web — Next.js app shell. Only app/ (URLs). Every page / route.ts is a thin file that
│  │                calls requireFirm(perm, path) + a loader from a module and renders that module's UI, or
│  │                re-exports a handler: export { POST } from '@ledgerlens/modules/clients/server/routes/api/clients/route'.
│  │                Data-entry entry stubs are plain .js/.jsx on purpose (that module has its own tsconfig).
│  └─ ui/           @ledgerlens/ui — design tokens (tokens.css) + shared React components
├─ backend/
│  ├─ app-modules/  @ledgerlens/modules — one folder per app section: <section>/server (loaders, actions,
│  │                routes/<url>/route.ts handlers, tests) and <section>/ui (screens). Sections: dashboard clients
│  │                ledger bookkeeping statements reconcile review reports exports whatsapp settings admin auth
│  │                marketing shared data-entry
│  ├─ worker/       @ledgerlens/worker — BullMQ processors, exports, ops (backup/health), seeds
│  ├─ server/       @ledgerlens/server — storage, queues, Redis pub/sub, email templates, audit, group sync,
│  │                export queries, report PDF building (shared by web + worker)
│  ├─ core/         @ledgerlens/core — pure logic: money/date/UTR parsers, validation + hold routing, extractors
│  │                (Claude + mock), document types, document entries, payment records, cash book, trial balance,
│  │                statements (PDF templates, auto-reader, balance check), recon matcher, tally report, proof merge,
│  │                Evolution client + webhook parsers
│  ├─ db/           @ledgerlens/db — Drizzle schema (schema.ts, schema-data-entry.ts), migrations in backend/db/drizzle,
│  │                sql/rls.sql, withFirm(), definer functions, backup / restore-test / fetch-backup scripts
│  ├─ config/       @ledgerlens/config — env schema (zod, fail fast), brand.ts (name + licence label)
│  └─ eval/         @ledgerlens/eval — extraction accuracy harness
├─ docker/          docker-compose.yml, docker-compose.coolify(-images).yml, Dockerfile (targets), Caddyfile, postgres/ init, k6/
├─ test-data/       Digital-Vetri-Complete-Test-Pack/ (acceptance pack) + _generator/ (rebuilds it)
└─ (root)           package.json, pnpm-workspace.yaml, pnpm-lock.yaml, turbo.json, tsconfig.base.json, eslint/vitest/
                    prettier configs, .env (never committed), .env.example, .github/workflows/{ci,images}.yml
```
The name "LedgerLens" lives only in `backend/config/src/brand.ts` (name, shortName "LL", owner "DigitalVetri", tagline,
support/sales emails, licence `priceLabel` "One-time licence" and `priceNote`).

### 2.4 Worker queues and schedules
| Queue | Concurrency | Purpose |
|---|---|---|
| `ingest-media` | 8 | Download media from Evolution (or storage for uploads), hash, normalise, store, route |
| `extract` | 8 (per-firm in-flight cap 4) | Read a capture with AI, validate, dedupe, route |
| `parse-text` | 8 | Rules-only reading of WhatsApp text messages |
| `statement-intake` | 4 (per-firm 2) | Read a bank statement file into lines |
| `reconcile` | 2 | 3-pass matcher for `{clientId, from, to, accountIds}`, statement entries |
| `document-sort` | 6 (per-firm 3) | Sort + enter a Client Document |
| `document-recheck` | 1 | Re-run pending payment / challan / loan documents after new statement lines |
| `books-sync` | 2 | Sync one client's Ledger into Books (Redis lock per client) |
| `books-sweep` | 1 | Every 10 min, enqueue books-sync for clients that need it |
| `export` | 2 | Build xlsx / csv / zip exports, streamed |
| `export-schedules` | 1 | cron `5 * * * *` — run due export schedules |
| `report-pdf` | 2 | Build client report PDFs |
| `group-sync` | 2 | Group list + admin check + invite code; daily cron `0 22 * * *` UTC |
| `wa-health` | 1 | Every 10 min, ping each instance state |
| `usage-rollup` | 1 | Every 60 min |
| `media-cleanup` | 1 | Daily 03:00 IST (`30 21 * * *` UTC) — retention deletes old images |
| `email` | 4 | Transactional email |
| `db-ops` | 1 | Backup 02:00 IST (`30 20 * * *` UTC), data check 02:30 IST (`0 21 * * *`), restore test Sunday 03:30 IST (`0 22 * * 6`) |

Per-firm fairness: a Redis in-flight counter per firm (BullMQ group keys are a paid feature), re-delay when over the cap.
Lock duration 120 s. Retries: 3 with exponential backoff on API/network errors only, never on validation failures.
`LL_INLINE_PIPELINE=1` makes `enqueue` a no-op so seeds can run processors inline without racing a running worker.

---

## 3. Data model

All tables: `id uuid pk default gen_random_uuid()`, `created_at`, `updated_at timestamptz`. Money `bigint` paise.
Migrations are plain SQL files in `backend/db/drizzle` (idempotent: `IF NOT EXISTS`, guarded `DO` blocks, re-runnable
backfills, never delete data). After every migration run, `sql/rls.sql` is re-applied idempotently.

### 3.1 Enums
- `firm_status`: active | past_due | suspended | cancelled · `member_role`: owner | admin | staff | viewer ·
  `membership_status`: active | invited | disabled · `wa_status`: pending_qr | connected | disconnected | banned
- `capture_status`: received | queued | processing | extracted | not_payment | awaiting_key | failed | not_entry | statement
- `capture_kind`: image | text | document · `entry_source`: screenshot | bill | text | manual | statement
- `pay_mode`: cash | upi | card | bank_transfer | cheque | unknown · `account_source`: auto | bank_match | manual
- `bank_account_kind`: bank | cash · `proof_kind`: screenshot | bill | text · `statement_source`: upload | whatsapp
- `statement_file_kind`: csv | xlsx | pdf_text | pdf_scanned | image
- `statement_parse_status`: queued | parsed | needs_mapping | needs_account | needs_password | awaiting_key | failed (+ reading states)
- `share_mode`: live | snapshot · `ops_kind`: backup | restore_test | health_check · `ops_status`: running | ok | warning | failed
- `upi_provider`: gpay | phonepe | paytm | bhim | bank_app | other · `txn_status`: success | failed | pending | unknown
- `txn_direction`: outflow | inflow | unknown · `review_state`: auto_approved | needs_review | approved | rejected | duplicate
- `recon_state`: unreconciled | matched | unmatched | manually_matched · `match_state`: unmatched | matched | ignored
- `export_scope`: group | client | all_groups · `export_kind`: xlsx | csv | zip · `export_status`: queued | building | ready | failed
- `schedule_frequency`: monthly | weekly | daily

### 3.2 Core tables (`backend/db/src/schema.ts`)
```
user               (Better Auth) name, email, email_verified, phone, two_factor_enabled, theme (default system),
                   role ('user' | 'admin' = platform admin), banned, ban_reason, ban_expires,
                   approval_status (pending | approved | rejected; default approved)
session            token, expires_at, ip_address, user_agent, user_id, active_firm_id, impersonated_by
account            provider_id, account_id, tokens, password hash
verification       identifier, value, expires_at
two_factor         secret, backup_codes, verified, failed_verification_count, locked_until
firms              name, slug (unique), gstin, status, settings jsonb (auto_approve_threshold default 0.90,
                   max amount, retention_months, timezone 'Asia/Kolkata', react_on_capture false,
                   include group link in exports false, preset ask messages …), monthly_volume, onboarded_at,
                   anthropic_key_enc, anthropic_key_hint, anthropic_key_verified_at, resend_key_enc, resend_key_hint, email_from
memberships        firm_id, user_id, role, invited_by, invite_email, invite_token_hash, invite_expires_at, status
wa_connections     evolution_instance (unique), phone_number, owner_jid, owner_lid, display_name, status,
                   webhook_secret (encrypted), last_qr, last_seen_at, disconnected_at
clients            name, code, gstin, notes, books_auto_post (default true), archived_at
client_groups      client_id, wa_connection_id, group_jid (unique per connection), group_name, capture_enabled (default true),
                   joined_at, bot_is_admin, invite_code (encrypted), invite_fetched_at, left_at, short_id char(4)
captures           client_id, client_group_id (nullable; CHECK group or client), wa_message_id (unique per group),
                   sender_jid, sender_phone (E.164 or null for @lid), sender_name, resubmission_of, quoted_message_id,
                   raw_message jsonb (Evolution {key, message}), message_ts, caption, kind, text_body, document_name,
                   document_mime, image_key, original_key, image_sha256, image_phash, mime, bytes, status, error,
                   attempts, image_deleted_at
transactions       (= Ledger entries) client_id, client_group_id, capture_id (nullable), document_id, short_id char(8)
                   (base62, unique per firm), amount_paise, currency 'INR', txn_at, utr char(12), upi_txn_id, provider,
                   txn_status, payer_{name,vpa,account_masked,bank}, payee_{…}, remarks, category, direction,
                   field_confidence jsonb, overall_confidence numeric(4,3), validation_flags text[], model_used,
                   extraction_raw jsonb, review_state, duplicate_of, reviewed_by, reviewed_at,
                   recon_state, bank_line_id, recon_note, recon_confidence,
                   source, bill_no, bill_kind, bill_tax jsonb {partyGstin, taxable, cgst, sgst, igst, asset, loan…},
                   pay_mode, account_id, account_source, party_name, narration, transfer_id (bank↔cash pair)
                   CHECK txn_capture_unless_manual: capture_id or document_id or source in ('manual','statement')
transaction_edits  (append-only) transaction_id, user_id, field, old_value, new_value
entry_proofs       transaction_id, capture_id, kind, is_primary (one primary per entry)
bank_accounts      client_id, kind, bank_name, account_masked, last4, ifsc, nickname, opening_balance_paise,
                   opening_date, pdf_password_enc, is_default, archived_at
                   unique (firm, client, lower(bank_name), last4); one Cash account per client (DB trigger on client insert)
bank_mappings      bank_name, header_fingerprint, column_map jsonb, date_format, header_row
bank_statements    client_id, bank_account_id, bank_name, account_masked, period_start, period_end, file_key,
                   file_name, file_kind, source, capture_id, mapping_id, row_count, status, parse_status,
                   parse_error, opening_balance_paise, closing_balance_paise, model_used, uploaded_by
bank_lines         statement_id, bank_account_id (inherits statement's via trigger), posted_at, narration, ref_no,
                   extracted_utr, debit_paise, credit_paise, balance_paise, match_state, transaction_id,
                   line_hash (unique per firm+account), ignore_reason
client_documents   client_id, parent_id (ZIP), file_name, mime, bytes, file_key, sha256, status, doc_type,
                   type_source (ai|guess|person), confidence, reason, period, party, summary, model_used,
                   uploaded_by, capture_id, statement_id, result jsonb
report_snapshots   (append-only, only pdf_key updatable) client_id, period_from, period_to, account_ids, version, payload, pdf_key
share_links        client_id, token_hash (unique), token_enc, mode, snapshot_id, period_from/to/preset, account_ids,
                   allow_period_change, pin_hash (argon2), expires_at, revoked_at, show_proofs, view_count,
                   last_viewed_at, pdf_key
exports            scope, client_group_id, client_id, period_start, period_end, kind, status, file_key, file_name,
                   file_count, progress_done, progress_total, options, error, requested_by, schedule_id
export_schedules   frequency, day_of_month, weekday, scope, client_group_ids uuid[], email_to text[], active, last_run_at
usage_counters     pk (firm_id, period YYYY-MM): captures_processed, ai_calls_haiku, ai_calls_sonnet, ai_cost_micro_usd
audit_log          (append-only) firm_id (null = platform action), actor_user_id, action, entity, entity_id, meta, ip
feature_flags      key, enabled, description
ops_runs           (platform, no RLS, owner-written) kind, status, started_at, finished_at, details, error, triggered_by
```
CHECKs: amounts ≥ 0; debit and credit not both > 0; period order; last4 / IFSC format; snapshot link ⇒ snapshot id;
text capture ⇒ body. Triggers: auto Cash account on client insert; bank line inherits statement account; entry account
belongs to the same client; proof and entry belong to the same firm.

**Minimum indexes:** `transactions (firm_id, client_id, txn_at desc)`; partial `transactions (firm_id, review_state)
where review_state='needs_review'`; `unique transactions (firm_id, utr) where utr is not null and review_state not in
('duplicate','rejected')`; `captures (firm_id, image_sha256)`; `unique captures (wa_message_id, client_group_id)`;
`bank_lines (firm_id, extracted_utr)`; plus indexes for Books, Statements, Tally and Reports queries.

### 3.3 Books tables (`backend/db/src/schema-data-entry.ts`, prefix `de_`)
Every table has `firm_id` + `company_id` and RLS.
```
de_companies            name (unique per firm+space), gstin, pan, tan, state, gst_registration_type (regular|composition|
                        unregistered|sez|overseas), export_under_lut, fy_begin_month (4), books_begin_from,
                        base_currency, client_id, space ('data_entry' | 'auditos')
de_financial_years      label, start, end, closed
de_groups               name, parent_group_id, nature (assets|liabilities|income|expenses), affects_pl, is_primary
de_ledgers              group, opening balance + Dr/Cr (+ year), gstin, pan, state, gst reg type, credit days,
                        bank name/number/IFSC, tax_config_json {gst_component, rate, hsn}
de_voucher_types        code, numbering_method (auto|manual), prefix, suffix, start_number, current_number,
                        affects_accounts, affects_stock, is_order
de_vouchers             fy, type, number (unique per company+type), date, reference no/date, party ledger, place of
                        supply, status (active|cancelled), totals, cgst/sgst/igst/cess, round_off, grand_total, due date,
                        currency, exchange_rate, version, cancel fields
de_voucher_entries      voucher, ledger, Dr/Cr, amount, foreign amount, cost_centre (free text), bank date,
                        reconciled_at, statement line (unique)
de_bill_allocations     entry, ledger, bill_ref, method (new|against|advance|on_account), amount, due date
de_voucher_revisions    version, action, before/after json, actor
de_bank_statement_lines bank ledger, date, description, ref, debit/credit/balance, import batch, status
de_bank_reconciliations statement date, book balance, statement balance, difference, counts
de_bank_categorize_rules pattern, counter ledger, direction, priority, source
de_tax_rates            tax_type, hsn/sac, section, rate_bp, cess_bp, threshold, effective_from (GST, TDS, TCS)
de_settings             key, value json
de_backups              full JSON payload, counts
de_import_mappings      (company, target sales|purchase|receipt|payment) column map, date format, version
de_import_runs          file sha, mapping version, created/skipped/updated counts, total
de_client_reports       from, to, sections, storage path of generated HTML
de_stock_groups, de_stock_categories, de_units (decimals), de_godowns (parent)
de_stock_items          group, category, unit, hsn, gst_rate_bp, reorder level, standard cost/price, valuation avg|fifo, batch tracking
de_stock_batches        mfg / expiry dates
de_stock_openings       item, godown, batch, fy, qty (milli-units), rate, value
de_voucher_items        direction in|out, qty, rate, discount, taxable, hsn, gst rate, cgst/sgst/igst/cess, sales ledger
de_employees            code (unique per company), name, department, employment type, PAN, bank, UAN, ESI no
de_pay_heads            head type, calc type, value, percent, statutory, ledger, payable_ledger_id, component
de_salary_structure_lines employee, head, value/percent, effective_from
de_attendance_records   employee, period, payable/present/LOP/paid leave/unpaid leave/holidays, overtime minutes
de_payroll_runs         period (unique per company), status draft→processed→needs_review→posted|cancelled, method
                        computed|register, gross, deductions, employer, net, voucher, issues, approval fields,
                        previous_voucher_ids, salary_payable_ledger_id, source_import_ids, source_totals
de_payroll_lines        run, employee, head, amount
de_payroll_payments     kind salary|statutory, liability ledger, paid from, method, voucher
de_payroll_imports      kind, sha (unique per company), document, status, issues
de_capture_postings     transaction (unique per company), status posted|skipped|failed, voucher, counterparty,
                        ledger, auto, fingerprint, error
```

### 3.4 Migration history (keep the order; new work starts at 0023)
0000 init (base enums, 24 tables) · 0001 captures.raw_message, owner_jid/lid · 0002 2FA lockout · 0003 drop billing ·
0004 BYOK keys, `quota_hold`→`awaiting_key` · 0005 platform admin columns · 0006 user approval · 0007 books & tally
(bank_accounts, entry_proofs, ops_runs, report_snapshots, share_links, enums, triggers, backfills) · 0008 bank account
unique on bank+last4 · 0009 manual uploads (group nullable) · 0010 share link token_enc · 0011 cash transfers
(transfer_id) · 0012 data entry (18 `de_*` tables) · 0013 capture postings · 0014 client_groups.left_at · 0015 inventory +
payroll tables · 0016 company space · 0017 auto books (books_auto_post, posting fingerprint/error/failed) · 0018 bill_kind +
bill_tax · 0019 client_documents · 0020 documents → books (entry_source 'statement', document_id, doc capture/statement
links) · 0021 entry origin check · 0022 payroll automation.

---

## 4. Modules and features (with acceptance criteria)

Each module lists what to build, then **AC** = acceptance criteria that must be demonstrated by tests or evidence.

### 4.1 Auth, registration approval, onboarding, members
- Better Auth: email + password (min 10 chars, argon2id, auto sign-in), password reset by email, magic link (15 min),
  Google only when `GOOGLE_CLIENT_ID/SECRET` are set, TOTP 2FA (password → QR → verify → backup codes; failed-attempt
  lockout), admin plugin (`defaultRole 'user'`, `adminRoles ['admin']`). Sessions 14 days, rotated daily, cookie cache
  60 s, Redis secondary storage. Rate limits: 100/min overall; 5/min per IP+email on sign-in, magic link, 2FA verify.
- **Registration approval:** a new user is `approval_status='pending'` unless their email is in `SUPERADMIN_EMAILS`;
  platform admins are emailed; pending users see `/pending`; admins approve/reject in `/admin/approvals` and
  `/admin/users`. Approval is read fresh from the DB on each request. Accepting an invite approves the user.
- **Bootstrap admins:** emails in `SUPERADMIN_EMAILS` are promoted to `role='admin'` on sign-in / first admin visit.
- Sign-up creates the firm + owner membership via the definer function `ll_create_firm`. Logins are audit-logged per firm.
- **Members:** invites by email (token hash stored, expiry) and **owner-created members** (`/api/members/create`):
  owner/admin creates the account directly (admin/staff/viewer; only the owner can create admins), approved and
  email-verified at once; no password given → email a set-password link; existing account → added to the firm.
- **Onboarding wizard `/onboarding`:** Firm (name, GSTIN optional, monthly volume) → Connect WhatsApp → Map groups → Done.
  Shows the WhatsApp risk disclosure (§4.2).
- **AC:** pending user cannot reach the app; approved user can; invite acceptance approves; a firm can never lose its
  last owner; 2FA lockout works; login rate limit returns 429.

### 4.2 WhatsApp ingestion (Evolution API)
> **Risk disclosure (onboarding, FAQ and Terms):** Evolution connects as a WhatsApp *linked device*, not Meta's official
> Business API; WhatsApp may restrict or ban the number. Firms must use a **dedicated number**, never a personal or main
> business number. The product survives a ban: a new number re-maps existing groups by `group_jid` once it is added.

**Connection flow.** Connect → `POST /api/wa/connections` → Evolution `POST /instance/create`
`{instanceName: firm_{firmId}_{shortid}, qrcode: true, integration: "WHATSAPP-BAILEYS"}` → set webhook (nested body!)
`POST /webhook/set/{instance}` `{webhook:{enabled, url: {EVOLUTION_WEBHOOK_BASE_URL|APP_URL}/api/webhooks/evolution/{connectionId},
headers:{"x-ll-secret": secret}, byEvents:false, base64:false, events:["QRCODE_UPDATED","CONNECTION_UPDATE","MESSAGES_UPSERT","GROUPS_UPSERT"]}}`
→ UI shows the QR live (SSE, poll fallback) → scan from WhatsApp → Linked devices → on `connection.update` state open:
status `connected`, fetch groups → mapping step.

**Evolution v2.3.7 facts (verified; re-verify whenever the image tag changes):**
- Every call sends header `apikey: <EVOLUTION_GLOBAL_API_KEY>`; wrong key → 401; errors `{status, error, response:{message:[…]}}`.
- Endpoints: `POST /instance/create`; `GET /instance/connect/{i}` (QR `{pairingCode, code, base64, count}`);
  `GET /instance/connectionState/{i}` (`open|connecting|close`; missing state → map to `unknown`);
  `DELETE /instance/logout/{i}`; `DELETE /instance/delete/{i}`; `POST /webhook/set/{i}` (flat body → 400);
  `GET /webhook/find/{i}`; `GET /group/fetchAllGroups/{i}?getParticipants=false` (param **required**, `[]` when not
  connected); `GET /group/participants/{i}?groupJid=…@g.us` (`groupJid` must match `^[\d-]+@g.us$`);
  `GET /group/inviteCode/{i}?groupJid=…` (`{inviteUrl, inviteCode}`; 404 when not admin);
  `POST /chat/getBase64FromMediaMessage/{i}` `{message:{key, message}, convertToMp4:false}`;
  `POST /message/sendText/{i}` `{number: groupJid, text, quoted:{key:{id, remoteJid, fromMe, participant}, message}}`;
  `sendMedia` for PDFs; `POST /message/sendReaction/{i}`.
- Webhook envelope `{event, instance, data, destination, date_time, sender, server_url, apikey}`; **event names on the
  wire are lowercase dotted** (`messages.upsert`, `connection.update`, `qrcode.updated`, `groups.upsert`); the
  subscription list uses uppercase. `normalizeEventName()` accepts both. Envelope `apikey` is the instance token — never
  used for auth (consider `AUTHENTICATION_EXPOSE_IN_FETCH_INSTANCES=false`).
- QR limit reached → `{message:"QR code limit reached…"}` then `connection.update` state `refused`; logged out = statusReason 401.
- `messages.upsert` data: `{key:{remoteJid, fromMe, id, participant, participantAlt?, remoteJidAlt?}, pushName,
  message:{imageMessage|documentMessage|documentWithCaptionMessage|conversation|extendedTextMessage…}, messageTimestamp (unix s)}`.
  Buffers arrive as index-keyed objects.
- Evolution runs with `DATABASE_SAVE_DATA_NEW_MESSAGE=false`, so media download and quoted replies **need the raw
  `{key, message}`**: the webhook stores it on the capture (`raw_message`) and passes it back later.
- No "am I admin" endpoint: call participants and compare id/phoneNumber/lid digits with the connection's wuid/lid,
  then fetch the invite code only if admin; 404 = not admin.

**Webhook handling.** (1) Verify `x-ll-secret` with constant-time compare via `ll_wa_connection_lookup` → 401 otherwise.
(2) Ignore `fromMe`, non-group JIDs, unmapped groups, `capture_enabled=false`. (3) Accept images, documents (pdf, xlsx,
csv, images; incl. `documentWithCaptionMessage`) and text (`conversation`, `extendedTextMessage`); anything else ignored.
(4) Idempotency: insert capture `ON CONFLICT (wa_message_id, client_group_id) DO NOTHING`; no insert → 200 and stop.
(5) Respond 200 within 300 ms; everything else async. (6) Files → `ingest-media`; text → `parse-text`.
Abuse caps: 10 MB images (20 MB PDFs/statements), 60 captures per group per minute.

**Sender phone.** `participantPhoneJid` from `participant` if it is a phone JID (`@s.whatsapp.net`), else from
`participantAlt`, else `null`. Privacy IDs (`@lid`) never yield a phone. Never guess. Always keep `pushName`.

**ingest-media.** Download via Evolution (or read from storage for manual uploads) → sha256 + 64-bit DCT pHash →
normalise (auto-rotate, ≤ 2000 px long edge, JPEG q85; keep the original too) → store at
`{firmId}/{clientId}/{yyyy}/{mm}/{captureId}.{ext}` → route: xlsx/csv → statements inbox; text PDF with statement
score ≥ 0.6 or password-protected → statements inbox; caption "statement / stmt / passbook" → statements inbox with no
AI; other PDFs and images → `extract`.

**Groups.** Group sync on connect, on "Refresh" and daily: list groups, `left_at` when the number leaves, admin check,
encrypted invite code when admin; otherwise `bot_is_admin=false` with the hint "Make this number a group admin to
include an 'Open in WhatsApp' link in exports."

**Connection health.** `connection.update` close → `disconnected`, global red banner (dismiss-proof until fixed) +
email to admins; `wa-health` cron every 10 min. Optional reactions (✅ processed, ⚠️ needs review) exist but are OFF by
default (bot activity raises ban risk).

**AC:** replayed webhook → one capture; unmapped group and fromMe ignored; wrong secret → 401; `@lid` sender → name
only; image/text/pdf/xlsx/csv/wrapper all routed correctly; p95 webhook < 300 ms under 50 captures/s for 60 s with 0 lost.

### 4.3 Captures: screenshots, bills, text messages
**Manual upload** (`POST /api/captures/upload`, Clients → company → Photos → "Upload photos or bills"): drag & drop up
to 30 files, JPG/PNG/WEBP ≤ 10 MB, PDF ≤ 20 MB; creates a capture with no group; same pipeline. Audited `capture.upload`.

**Extract job (`processExtract`).**
1. Exact duplicate (same sha256 within the firm in 90 days, or the same file already in Client Documents) → entry
   `review_state=duplicate`, `DUP_IMAGE`, `duplicate_of`; no AI call, not charged.
2. No key or licence suspended → `awaiting_key` (released when a key is saved).
3. Primary model (Haiku) reads with tool `record_upi_transaction`; one call classifies **and** reads:
   `document_type` payment_screenshot | bill | bank_statement | other. PDFs are sent as `document` blocks.
4. `other` → capture `not_payment` ("Other images" / Photos tab, with **This is a bank statement** / **This is a bill**;
   a person's correction wins; bill re-run uses `forceType:'bill'`). `bank_statement` → statements inbox.
5. Validate (§6.1). If any critical flag or overall confidence < firm threshold (default 0.90) → retry once with the
   fallback model (Sonnet). Fallback wins if it passes, or has fewer critical flags, or equal flags with higher confidence.
6. Pass → `auto_approved` (straight into the Ledger). Fail → held (`needs_review`) with flags; routing per §6.2.
7. UTR duplicate → `duplicate` + `DUP_UTR`. Near-duplicate image → `DUP_IMAGE_SIMILAR` (rule in §6.3).
- `direction` from `screenshot_perspective`: sender → outflow, receiver → inflow. Own sales invoice → inflow.
- Cash bills → the client's Cash account.
- Errors: connection / 429 / 5xx / 529 / 408 / 409 → transient (retry); other API errors, refusals or "no tool call" → permanent.
- Every AI call is counted in `usage_counters` (calls per model, `ai_cost_micro_usd`) and in `extraction_raw` (model, tokens, latency).

**Bills (from captures).** `validateBill`: MULTI_TOTAL else BILL_TOTAL_MISSING, AMOUNT_RANGE, DATE_MISSING/DATE_FUTURE,
LOW_CONF_FIELD (amount, date or overall < 0.85), HANDWRITTEN, CASH_OVER_LIMIT. No UTR/status flags for bills.
**Every handwritten bill goes to Review**, never straight to the Ledger (handwritten notes often lack shop, date, bill no.
and pay mode).

**Text messages (`parse-text`, rules only, no AI).** e.g. "paid 5000 rent", "received 12000 from Ravi cash", "tea 40
cash", Tanglish phrasing. Chat ("hi", "ok") → `not_entry` (stored, not posted). Uncertain → Review with flags.

**One payment = one entry (`core/proof-merge.ts`).** A bill and the screenshot of the same payment become one entry
with several proofs (`entry_proofs`); `transactions.capture_id` stays the primary proof. Outcomes: attach / promote /
ambiguous ("Is this the same payment?" side-by-side: **Same payment: attach** / **Different payment**) / duplicate.
Reversible: "Split this proof into its own entry". All audited; re-tally debounced.

**"Paid via" (`core/books.ts`).** Entries carry `account_id` + `account_source` auto | bank_match | manual. A bank match
sets "paid via" (the bank is the truth); a person's choice is never overwritten.

**AC:** "tea 40 cash" → Cash entry; bill duplicating a screenshot → one entry with proofs [bill, screenshot];
duplicate screenshot posted twice → second is duplicate; no key → `awaiting_key` → key saved → processed.

### 4.4 Client Documents pipeline (uploads of any document)
Clients → company → **Client Documents**: bulk upload (files and ZIPs). Each file becomes a `client_documents` row and
goes through **sort → route by type and purpose → enter / reconcile / file**. Status: uploaded → reading → sorted |
needs_check | cant_read (| checked); a ZIP parent becomes `sorted` with type `zip_folder` after unpacking.

**4.4.1 Document types and purposes** (`core/document-types.ts`)
| Purpose | Types | What happens |
|---|---|---|
| `post` | sales_invoice, purchase_bill, expense_bill, fixed_asset_bill, credit_note, debit_note | Ledger entries with validation flags |
| `bank` | bank_statement | Statement intake (§4.5) |
| `cash` | cash_book | Cash book reader |
| `payment` | customer_payments, supplier_payments, advances | Explain bank lines / create cash entries |
| `opening` | trial_balance, balance_sheet, opening_balances | Books opening balances |
| `outstanding` | debtors_outstanding, creditors_outstanding | Openings or reconciliation (by date) |
| `reconcile` | sales_register, purchase_register, gst_return (GSTR-1/3B), gst_2b (2B/2A), tds, party_statement | Reconcile with the Ledger only — **no new entries** |
| `tax_payment` | tax_challan | Match bank line, post to tax ledger |
| `loan` | loan | Split disbursal and EMIs |
| `reference` | sales_order, purchase_order, asset_register, asset_disposal, agreement, salary, attendance, stock, other | Filed as reference |
Unknown type codes → purpose `reference`, label "Not sorted yet".

**4.4.2 Sorting** (worker `documents.ts`, core `documents.ts`), in this order:
1. Claim the row (uploaded/reading → reading); file missing from storage → `cant_read`.
2. **ZIP:** unpack up to 500 children (skip `__MACOSX`, `.DS_Store`, `Thumbs.db`, dotfiles); each child gets its own
   sha256 and `document-sort` job (3 attempts, exponential backoff 10 s).
3. **Blur check before any AI call:** grayscale, resize to 1000 px wide, count pixels whose Laplacian
   |4c−l−r−u−d| > 60 per 1000 px; < 1.5 → `cant_read` "Recheck: the photo is too blurred…" (images under 300×300 are
   not judged; sharp text scores 7+). Type guessed from the file name.
4. **Readability (`readableInput`):** empty → cant_read; PDF password-protected or damaged → cant_read; PDF ≤ 20 MB
   sent as a file, larger sent as text if > 50 chars of text else cant_read; jpg/png/webp/gif/HEIC re-encoded to JPEG
   ≤ 2000 px q85; xlsx/xlsm/docx → text (Excel capped ~400 lines); old .xls/.doc → cant_read with "save as" advice;
   csv/txt/xml/json/tsv decoded honouring UTF-16 BOMs; other extensions → "Unknown file format".
5. **AI sort** (Haiku, forced strict tool `record_document`, text clipped to 12,000 chars, prompt includes the client's
   name and GSTIN so sales vs purchase can be told): doc_type, confidence 0–1, readable, unreadable_reason,
   unreadable_parts (total, amount, date, invoice_no, party, gstin, tax, taxable_value), period, party, summary.
   Key errors (401/billing) → needs_check "The AI key did not work"; 400 → cant_read; other errors → retry.
6. **Keyword fallback (`guessDocType`)** with no key, in mock mode and on failure: ordered regex list (gst_2b first …
   expense_bill last) on the file name (confidence 0.6) then the first 4000 chars of text (0.5); else `other`.
7. **Post-sort rules** (thresholds `SURE=0.75`, `FAIR=0.5`): a person's type wins (confidence 1); not readable →
   cant_read "Recheck: …"; a critical part unreadable (total, amount, date, taxable_value, tax) for purposes post,
   payment, tax_payment, cash, bank → cant_read "Recheck: the X cannot be read"; no key → needs_check; **mirroring**:
   if the "other party" is the client itself, swap sales_invoice↔purchase_bill and credit_note↔debit_note; posting
   purposes (post, payment, tax_payment, cash, bank, opening, outstanding, loan) need ≥ SURE, others ≥ FAIR; between
   0.3 and the bar for xlsx/xls/csv, confirm by running that type's own column reader (bank columns, cash book,
   payment records, register invoices, opening balances) — rows read → sorted; else needs_check "Not sure whether this
   is X: confirm the type". A person confirming the type re-enqueues with `enter:true` (skip sorting).
8. After sorting, `enterDocument` runs at once.

**4.4.3 Invoices and bills → Ledger entries** (`core/document-entries.ts`)
- Reader: Sonnet, tool `record_invoices` `{invoices:[…]}` (several invoices per file allowed), fields: seller/buyer name
  and GSTIN, invoice_no, date, hsn, description, taxable_value, cgst, sgst, igst, cess, round_off, total,
  is_credit_or_debit_note, handwritten, lines[{item, amount}], unreadable[], place_of_supply, reverse_charge, discount,
  other_charges, tax_inclusive, total_printed, payment_printed. Only PDF/JPEG/PNG/WebP/GIF go to AI; spreadsheet
  invoices are read by `registerInvoices` (no AI).
- **Client side:** GSTIN match, then business-name match; if neither/both, the doc type decides and
  `INVOICE_SIDE_UNCLEAR` is raised (not for expense bills or a handwritten slip naming nobody).
- **Entry kind:** sale | purchase | sale_return | purchase_return | expense. Inflow only for sale and purchase_return.
  `asset=true` for fixed_asset_bill purchases.
- **Credit / debit notes printed in minus figures** are accepted: total, taxable and each tax are taken as absolute
  values; the return kind carries the direction.
- **Payment mode:** from printed payment text (card, upi, bank_transfer, cheque, cash; credit terms or several modes → none),
  else a cash party → cash. Handwritten: cash if it says paid/received/settled, or it is an expense / names no party
  without credit terms. A handwritten slip with no date uses the received date.
- **Flags:** HANDWRITTEN; UNREADABLE_PART (printed, a critical part unreadable: total, date, invoice_no, party, gstin,
  taxable_value, tax); **BILL_TOTAL_MISSING** (total null/≤0, or the total is not printed → **Recheck**); DATE_MISSING;
  INVOICE_NO_MISSING (not expenses/handwritten); PARTY_MISSING (not expenses, not cash); LINES_NOT_TOTAL;
  CASH_OVER_LIMIT (cash outflow > ₹10,000, sec. 40A(3)); GSTIN_FORMAT (`^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$`);
  GST_SPLIT (CGST/SGST with IGST, or CGST ≠ SGST); **GST_TYPE_WRONG** (place-of-supply check: no reverse charge and no
  GST_SPLIT; supplier state = first 2 digits of seller GSTIN; supply state = state code 01–38 or state name from
  place_of_supply, else buyer GSTIN prefix; same state with IGST > 0, or different states with CGST+SGST > 0);
  INVOICE_TAX_MISMATCH.
- **Calculation check (LINES_NOT_TOTAL):** `near(a,b)` = |a−b| ≤ max(₹1, |round_off|). With sum = Σ|line amounts|,
  disc = discount, chg = other charges, tax = all taxes, the bill passes if any holds: sum≈total; sum≈taxable;
  sum−disc+chg≈taxable; sum−disc≈taxable; sum−disc+chg+tax≈total; sum+tax≈total; tax_inclusive and sum−disc+chg≈total.
- **Tax check (INVOICE_TAX_MISMATCH):** diff = total − (taxable + cgst + sgst + igst + cess); acceptable if 0, = round_off,
  or within ±100 paise; passes if diff, diff−chg, diff+disc or diff−chg+disc is acceptable. Cess folds into taxable when fine.
- **Handwritten split:** a handwritten expense with ≥ 2 lines that sum exactly to the total and fall under ≥ 2 expense
  heads (Staff Welfare, Travelling Expenses, Fuel, Electricity, Rent, Salary) becomes one entry per head.
- **Decision:** no date, no amount or any critical flag → held; else `auto_approved`. Entries: source `bill`, `bill_tax`.
- **Duplicates:** `sameInvoice` = same kind + same normalised bill number (alphanumeric, leading zeros stripped) + same
  amount + same party (GSTIN if both, else name) → skipped as duplicate. Same photo already uploaded or sent on WhatsApp
  → DUP_IMAGE_SIMILAR. Handwritten with no bill number and same kind + amount + IST day → POSSIBLE_SAME_PAYMENT.
- Re-reading a document rejects its earlier non-approved entries ("Replaced: the document was read again"). Illegible
  printed invoices note "Send a clearer copy of — …". Then `scheduleBooksSync`.

**4.4.4 Reconcile-only documents** (`doc-matching.ts`) — never create entries.
- **Registers** (sales/purchase): rows via `registerInvoices` → `reconcileRows`: bill numbers equal, GSTIN agrees when
  both have one, else names agree; amount difference > 100 paise → mismatched; Ledger invoices in the list's date range
  but not on the list → extra. Sales side compares sale + credit notes; purchase side purchase + debit notes + expenses.
  Stored: `{filed:'reconciled', recon:{rows, matched, missing, mismatched, extra}}`, audited `document.reconciled`.
- **GSTR-3B:** month of the period (unreadable → held); seven totals (outward taxable, output IGST/CGST/SGST, ITC
  IGST/CGST/SGST) vs that month's Ledger bills (notes negative); difference > ₹1 → mismatch. Cash tax paid is "posted
  from its challan". **GSTR-1** rows vs sales. **GSTR-2B/2A** rows vs purchases (Ledger invoices missing from 2B ⇒ ITC
  not yet available).
- **TDS papers** (26Q, 26AS, Form 16A, TDS registers): client is deductor if its name matches → compare with
  purchases/expenses; else with sales; match by bill reference, else party + amount. The TDS deposit posts from its challan.
- **Party statements** (customer/supplier SOA, ledger copies, confirmations): invoice-like rows matched to that party's
  bills; closing balance reported only.
- **Reference** documents: `filed:'reference'`.

**4.4.5 Payment records** (customer_payments, supplier_payments, advances)
- Excel/CSV by columns (no AI): header in the first 25 rows with date + party + amount/received/paid; total rows
  skipped. PDF/photo proofs (receipts, NEFT/RTGS advice, cheques, cash vouchers, UPI screenshots) are read by the AI
  facts reader `payment` (date, party, amount, direction, mode, reference, against, advance).
- Side from the type (customer/supplier) or, for advances, a Received/Paid column or wording. Mode: cash | upi | cheque
  | bank | card | unknown (a 12-digit reference ⇒ upi). Missing date/party/amount/side → held, saying exactly what.
- **Match an existing Ledger entry** by UTR, else same direction + amount within ±3 days + same party (or a statement
  line with no party); a tie → held. On a hit, fill empty fields: party, category (customer | supplier |
  customer_advance | supplier_advance), bill no = "against"; audited `transaction.explained`. Different party already
  set → held.
- **Bank payments only match their bank line — never create entries.** Not on a statement yet → `pending`; the date is
  already covered by a parsed statement and no line matches → held "not on the bank statement".
- **Only cash payments create entries** (source bill, auto_approved, Cash account, category).
- `document-recheck` re-runs pending (and held payment/challan/loan) documents whenever new statement lines arrive.

**4.4.6 Tax challans** — facts: tax (gst | tds | advance_tax | self_assessment_tax | other), date, amount, reference,
period. Match an outflow bank line of the same amount within −2…+7 days (closest wins; tie → held; none → pending/held).
The line's category becomes tax_gst | tax_tds | tax_advance | tax_self | tax_other and posts to **GST Payable** (Duties
& Taxes), **TDS Payable** (Duties & Taxes), **Advance Income Tax** (Loans & Advances (Asset)), Income Tax Paid (Loans &
Advances (Asset)), Taxes Paid (Duties & Taxes). A line already explained differently is not changed (held).

**4.4.7 Loan papers** — facts: lender, account, principal, rate, tenure, emi, disbursal_date, net_disbursed,
processing_fee, fee_gst, first_emi_date, outstanding, schedule[{no, date, emi, interest, principal, closing}].
- **Disbursal:** net = net_disbursed or principal − fee − GST; net + fee + GST ≠ principal → held. Match an inflow line
  (−2…+5 days) → `loan_in`. Books Receipt: Dr Bank (net), Dr Loan Processing Charges (Indirect Expenses), Dr Input
  CGST/SGST (fee GST half each), Cr "<Lender> Loan A/c" (Secured Loans).
- **Each EMI** dated ≤ today: principal + interest ≠ EMI → held. Match an outflow line (−3…+5 days) → `loan_emi`.
  Books Payment: Dr Loan A/c (principal), Dr Interest on Loan (Indirect Expenses), Cr Bank; re-checked at posting.
- Repeat papers for the same loan count lines already explained as matched; nothing due yet → reference.

**4.4.8 Opening trial balance / outstanding lists** (Excel, CSV, PDF or photo)
- Excel/CSV via the sheet reader; PDF/photo via facts reader `balances` `{as_of, rows[{ledger, group, debit, credit}]}`.
- As-on date: printed "As on/at …", else facts `as_of`, else the file name (e.g. `30-09-2026`, `30nov`).
- Reader: header in first 25 rows; Amount column without Dr/Cr → creditors lists Cr, else Dr, minus flips; a figure-less
  row naming a group sets the group below; group from a Group column, ledger name, or heading; repeated parties
  netted; totals skipped.
- **Held:** TB debits ≠ credits ("opening TB not tallying"); no Books company and no as-on date; a ledger whose group
  cannot be told; a ledger holding a different opening typed by a person. Whole file held if anything is wrong.
- **As-on date vs books begin:** if no Books company exists, create it with books begin = as-on + 1 day. A
  debtors/creditors list dated **after** the books begin is a current list: it is **reconciled with Books** outstandings
  as of that date (state `reconciled`), **not set as openings**. If as-on + 1 > books begin and there are no earlier
  vouchers or typed openings, move books begin to as-on + 1 (audited `company.books_begin_moved`). Otherwise
  as-on + 1 ≠ books begin → held, telling the user to change the start date or send balances as on the day before.
- On success: P&L-group balances are netted into "Profit & Loss A/c" (Capital Account; profit = Cr); missing ledgers
  are created; import via `commitImport('opening_balances')`. Debtors/creditors lists set party-wise totals.

**4.4.9 Cash book** (Excel/CSV only, else held)
- **Every sheet is read.** Layouts: Receipts/Payments columns; Amount + Dr/Cr or Type; two-sided book (two Date columns,
  receipts left, payments right). Blank date repeats the one above. Opening/B/F and closing/C/F rows detected.
- Checks per sheet, each opening at the previous sheet's closing (first from the Cash account opening); any failure
  holds the whole file: every date readable; printed balance agrees row by row; cash never below 0; printed closing agrees.
- **No duplicates by row:** key date|direction|amount|particulars (lower-cased) → a second copy is held. Existing cash
  entry with same amount + direction within ±1 day → already entered.
- Transfer rows (withdrawn, ATM, deposit, bank, self, contra) need an opposite non-cash Ledger line within ±2 days, else
  held ("upload that statement"). New rows → auto_approved cash entries (category `cash_book_ledger` for Tally-style
  "To X / By X" naming a Books ledger, else `cash_book`; "To/By X" with no such ledger → held). Party from "paid to X /
  received from X"; "Inv/bill no" → bill no. The book's opening is copied to the Cash account if it has none.

**4.4.10 Bank statement documents** → copied into `bank_statements` once and sent to `statement-intake` (§4.5).

**AC:** each type routes to its purpose; blurred photo → Recheck before any AI call; wrong-total bill → Correction;
GST-mismatch invoice → GST_TYPE_WRONG; cut invoice (total not visible) → Recheck; handwritten tea-shop bill → Review;
duplicate bill number / re-sent invoice → duplicate, not a second entry; registers / GSTR / TDS / party statements
create no entries; bank payment with no statement → pending, then matched once the statement arrives; cash voucher →
one cash entry; challan → tax ledger; loan → disbursal split + EMI split; opening TB not tallying → held; current
debtors list → reconciled not set.

### 4.5 Bank statements
- Sources: WhatsApp (files or caption), manual upload (drag & drop, many files, ≤ 20 MB), Client Documents.
- Screens: `/statements` (per financial year Apr–Mar coverage calendar per bank; items needing action) and
  `/statements/[clientId]` (tabs per bank + All banks; files with one clear action each: **Map columns · Choose account ·
  Enter password · Waiting for API key · Retry**; trash to remove a statement; virtualised lines with filters).
- **CSV/XLSX:** saved `bank_mappings` by header fingerprint → apply; else **auto-read** (header row with "date" and a
  narration word, a balance column, amount or debit+credit, detectable date format, no row errors, every row has a
  balance, running balance passes) → mapping saved; else `needs_mapping` → column-mapping dialog (preview 10 rows,
  dropdown per field: date, narration, ref, debit, credit, balance; date-format detector; header row).
- **Text PDF:** pdfjs-dist; try no password, then each account's saved password (AES-GCM) → else `needs_password`.
  Statement score ≥ 0.6 (keywords, opening/closing balance, IFSC, account no, column headings, dates; minus invoice
  markers). Templates in order SBI, HDFC, ICICI, Axis, generic heuristic (bank template needs detect ≥ 0.6). A lone
  dash is an empty cell; rows above the header on later pages and footer/note rows are skipped. No text → scanned path.
- **Scanned PDF / photo:** AI `StatementExtractor` (`ANTHROPIC_MODEL_STATEMENT` → fallback → Sonnet), result cached at
  `<fileKey>.parsed.json`; no key → `awaiting_key`.
- **Running-balance check:** each balance = previous − debit + credit (±1 paise); rows without balance carry forward;
  opening printed ("Opening Balance", Dr = negative) or derived by unwinding the first balance; failure → failed
  "Running balance does not add up at row N". Same-day lines are put back in bank order from the running balance.
- **Opening balance rule:** every statement path must set or derive the bank opening. Opening = first row's balance −
  its credit + its debit. **The earliest statement decides.** Books sets the ledger opening so the book balance on the
  day before the statement matches (only while the Books ledger opening is 0 or still statement-derived; a person's
  opening wins; a closed FY is skipped with a note, never failing the import). No balance column → say so and ask for
  the opening by hand.
- **`line_hash`** = sha256(accountId | IST day | credit−debit | normalised narration | balance; no balance → add the
  position among identical lines that day); insert `ON CONFLICT DO NOTHING` so overlapping statements never duplicate.
- **Auto-ignore:** SMS charges, GST on charges, interest, bank charges, own-account transfers (another account's last 4
  + self/trf words) → `ignored` with reason (undoable).
- **Statement → bank account linking** (in order): the statement's own account (e.g. password match); last 4 + same
  bank; exactly one account of that bank when last 4 unknown; file name contains exactly one account's last 4; sorted
  bank name + last 4; bank and number both printed but no account → create it (audited `bank_account.auto_create`).
  Else `needs_account` with a clear reason: "Neither the bank nor the account number is printed…", "The account number
  is not printed on this <bank> statement", or "The bank's name is not printed for account XXnnnn". Accounts match on
  bank **and** last 4 (SBI XX1234 ≠ City Union XX1234). `detectBankName` knows ~25 Indian banks and IFSC prefixes.
- Removing a statement deletes its lines, sets matched entries back to "Not checked" (clearing a paid-via that came only
  from that match), deletes the file, audits `statement.remove`, re-queues tally.
- After a parse: reconcile enqueued with 60 s delay (jobId bucketed per minute); other `needs_account` statements of the
  client are re-queued.
- **AC:** each PDF template, CSV mapping/needs_mapping, needs_account → choose, needs_password → saved password,
  overlap dedupe, charges ignored, mock AI photo, balance mismatch, `awaiting_key → key saved → parsed`, auto-create
  account, same last 4 at another bank is a different account. Narration fixtures for HDFC, SBI, ICICI, Axis, Kotak, BoB.

### 4.6 Ledger, Bookkeeping (receipts & payments) and Tally
- **Ledger** (`/ledger` → `/ledger/[clientId]`, read-only): company list (same table look as Bookkeeping), then entries
  grouped by day, newest first; day header shows date, money in, money out, end-of-day balance; each entry shows time,
  party, narration, in/out, paid via, proof icons, tally status and opens `/t/[id]`. Filters: period picker, account
  (all / each bank / Cash), in/out, WhatsApp group, search. Virtualised; desktop grid + mobile cards. Balance follows the
  chosen account. **The Ledger shows only sure entries** (held entries drop off; badges "Recheck — clearer copy needed"
  and "Held — correction needed" where shown). Empty period with older data → "No entries in this period — show data
  from <month>?" with a switch button. Old URLs redirect (`/ledger?client=X` → `/ledger/X`, `?group=G` → client of G).
- **Transaction page `/t/[id]`** (switches firm if needed): proofs (image / PDF / message bubble) with pager, fields with
  confidence, edit history, recon match, "Ask in group", split proof. `/r/[shortId]` → original proof full-screen.
- **Bookkeeping (single entry)** (`/books` → `/books/[clientId]`): tabs Bank Book (opening + running balance, statement
  closing vs book and the difference in plain words) · Cash Book · Summary (bar by account, line by week/month;
  transfers excluded) · Statements · Compare with bank (Tally embedded) · Create report · Entries (inline edit of party
  / paid via / narration). Primary **Add entry** (manual, audited, re-tally) and bank↔cash transfer (`transfer_id`
  pair). `PATCH /api/transactions/[id]` accepts party / narration / paid via (manual wins).
- **Maker-checker:** accounting fields edited by one person are approved by another.
- **Tally** (`/recon`): `core/tally.ts` `buildTallyReport` (pure; feeds screen, share page, snapshots, PDF). Matcher
  passes: (1) exact UTR (bank `extracted_utr` or `ref_no` = entry UTR); (2) same amount, |date| ≤ 1 day (card ≤ 2 days),
  same direction, unique on both sides, card last-4 strong hint; (3) leftovers: **proof without bank line = "Proof not in
  bank" (red — possible fake/failed/other account)**, **bank line without proof = "Missing proof" (amber)**. Cash is
  excluded. Re-tally debounced (`tally-{client}-{minute}`, 60 s). Screen: client + period + bank chips, **Run tally**,
  KPIs, coverage donut, per-bank and weekly charts; tables in order Missing proof → Proof not in bank → Ignored (undo)
  → Matched (collapsed); manual match (same amount ±3 days), "No proof needed" with reason, unmatch, **Ask for proof**,
  **Request all missing proofs** (one message, ≤ 20 items), shortcuts J/K/M/I/A; **Create client report**. Every manual
  match/unmatch is audited.
- **Statement entries:** after matching, each eligible statement line (unmatched lines, ignored lines other than own
  transfers, lines matched to an invoice) gets one auto_approved `statement` entry with words for ignore reasons
  ("Bank charges"); the entry steps aside (rejected) when a proof later covers the line.
- Period picker shared everywhere: This week … Last FY, Custom; `from/to` URLs (old `period=YYYY-MM` still works).
- **AC:** seeded scenario bucket counts equal expected (e.g. Ravi Textiles Nov 2026 all banks: 44 lines, 4 ignored,
  36 matched, 4 missing proof, 2 proof not in bank, 90.0 % coverage); SQL totals = Ledger = Bookkeeping numbers;
  20k-row ledger: no long task > 50 ms on scroll, filter < 300 ms.

### 4.7 Books — double-entry engine (AuditOS-style, Tally-like)
Two surfaces share one engine and tables but keep **separate companies** (`de_companies.space`, request header
`x-books-space`): **Books** at `/auditos-books/*` (a 1:1 copy of the AuditOS bookkeeping company workspace, space
`auditos`; autoBooks posts here) and **Data entry** at `/data-entry/*` (space `data_entry`; manual capture-to-voucher
flow). API: `/api/data-entry/[...path]` → dispatcher → routers. Do not add features beyond those listed here.

- **Companies:** one per client (`client_id`), GST registration fields, FY begin month (April), books begin from,
  financial years (create, close, reopen; posting into a closed year refused). Data-entry company list = simple
  one-row cards (initials circle, name, "state · GSTIN", "Books from", arrow).
- **Masters:** the 17 Tally primary groups seeded per company (Capital Account, Current Assets, Current Liabilities,
  Fixed Assets, Investments, Loans (Liability), Sundry Debtors, Sundry Creditors, Sales Accounts, Purchase Accounts,
  Direct/Indirect Expenses, Direct/Indirect Incomes, Duties & Taxes, Bank Accounts, Cash-in-Hand) with nature and
  affects-P&L; sub-groups; ledgers with opening Dr/Cr, GSTIN/PAN/state, credit period, bank details,
  `tax_config_json.gst_component` (the GST engine keys off the component, never the name). Bootstrap (idempotent): 18
  voucher types, Input/Output CGST/SGST/IGST ledgers, "Sales" and "Purchases" ledgers if empty, units Nos/Kg/Ltr/Hrs,
  godown "Main Location". Tax rates (GST/TDS/TCS). Settings groups: accounting (backdated entry, require narration,
  negative cash, bill-wise), inventory, gst (default 18 %, round off, require HSN), voucher (auto numbering, allow
  delete, confirm cancel), invoice print, payroll (PF 12/12 %, ESI 0.75/3.25 %, PT), audit (`freeze_before_date`),
  security (`require_approval_above_paise`).
- **Voucher types (code → prefix):** Payment PAY-, Receipt RCT-, Contra CTR-, Journal JNL-, Sales INV-, Purchase PUR-,
  Debit Note DN-, Credit Note CN- (last four also move stock); orders posting nothing: Quotation QTN-, Sales Order SO-,
  Purchase Order PO-; stock-only: Delivery Note DC-, Receipt Note GRN-, Stock Journal STJ-, Physical Stock PHY-,
  Rejections In RJI-, Rejections Out RJO-; Payroll PR-. The engine keys off `code`, never the editable name.
- **Posting engine `postVoucher`** (the only writer of vouchers, entries, items, bill allocations), in one transaction:
  total Dr = total Cr, at least one Dr and one Cr, every amount positive; all ledgers/items/godowns/batches in the same
  company; inactive ledgers refused; date in an open FY and not before books begin; number from the type's counter under
  a per-type lock, unique per (company, type, number); all or nothing. `alterVoucher` writes a before/after revision and
  bumps version; `cancelVoucher` keeps row and number (status cancelled; reports read active only); `restoreVoucher`.
- **GST:** sales/credit notes outward, purchases/debit notes inward; inter-state (supplier state ≠ place of supply, from
  GSTIN state codes) → IGST, else CGST+SGST half each; server recomputes each stock line's tax and refuses a mismatch
  (`tax_mismatch`); round-off limited to ₹1. Multi-currency vouchers (foreign amount for display).
- **Bill-wise:** allocations new / against / advance / on account; parts cannot exceed their line; ageing buckets not
  due, 0–30, 31–60, 61–90, 90+.
- **Banking:** bank book; statement import (paste or file: CSV/XLSX with saved mapping, net-banking PDF with password,
  scan via AI) with running-balance check and undo last import; line ↔ entry matching; auto-match only without doubt
  (reference ≥ 6 chars + amount within 60 days, or exactly one same-amount entry within 7 days); reconciliation
  snapshots; auto-categorise (saved rules → built-in rules → fuzzy party match → lazily created "Suspense" ledger) and
  commit as Receipt/Payment vouchers.
- **Reports:** Dashboard; Day Book; Ledger statement; Cash Book; Bank Book; registers (sales, purchase, payment,
  receipt, journal, contra, credit/debit note); Receivables and Payables (bill-wise, ageing); Trial Balance (opening,
  movement, closing); Profit & Loss; Balance Sheet (with closing stock); Group Summary; Cash Flow; Ratio Analysis;
  GST summary; **GSTR-1** (B2B, B2CL — limit ₹1 lakh from 1 Aug 2024, ₹2.5 lakh before — B2CS, credit notes, HSN
  summary; missing GSTIN/place of supply listed as exceptions, never defaulted); **GSTR-3B** (3.1(a), 4(A)(5) ITC, net
  payable); GST exceptions; TDS/TCS summary; e-invoice JSON and e-way bill payloads; audit trail (revisions, altered,
  cancelled, user activity, exceptions); global search.
- **Inventory:** stock groups/categories/units/godowns/items/batches/openings; quantities in milli-units; closing stock =
  opening + inward − outward; valued at average cost of what was held (never sales price); stock summary, item
  movement, godown summary; closing stock in P&L and Balance Sheet; negative stock per setting.
- **Payroll:** employees, pay heads, salary structure, attendance by month, process run, post run. **PF/ESI and every
  "% of Basic" head use the Basic actually earned after LOP** (pro-rated present ÷ payable days), PF capped by the PF
  wage ceiling; ESI on gross while within the limit; overtime hourly. **A deduction with no ledger is refused at
  posting** (`unmapped_pay_head`, suggesting "<head> Payable" under Duties & Taxes / Current Liabilities); earnings may
  use the default expense ledger. One consolidated voucher through Salary Payable; **employer contributions must debit
  expense and credit their payable ledger** (PF Payable, ESI Payable) so the voucher balances. The 0022 automation
  (salary-register / attendance imports, review → approval → post, salary and statutory payments) has its tables and a
  pure engine (`engine/payroll.ts`: sheet recognition, `computePayslip`, `checkRegister`, `salaryVoucherEntries`) —
  wire it into the service, routes and UI.
- **Import / export:** two-phase import (validate → commit; one bad row imports nothing unless "skip invalid") for
  groups, ledgers, stock items, vouchers, opening balances; Excel register import for sales/purchase/receipt/payment
  (saved mappings, auto-map headers equal to field names, sheet "Sales"/"Purchase" picks its register; vouchers
  classified new/unchanged/changed/skip so re-imports never duplicate; missing parties created with fuzzy match
  offers; party filled from the Sundry Debtors/Creditors line); JSON company export (`auditos.tally.company.v1`); Tally
  XML voucher export (best effort); backups + restore (new company unless replacement confirmed) + verify-restore.
  Ledger page "Ledgers file" / "Export vouchers" CSVs in the AuditOS import format; "Copy to Books" hand-off (30 min).
- **Client dashboard:** generated HTML file, and a live token link (§4.9).
- **Data entry extras:** Screenshots page (the client's approved captures; **Make voucher** pre-fills — payee ledger,
  bank by last 4 — person picks ledger and posts; skip/unskip; back to Review; entries still in Review → 409
  `not_reviewed`; never auto-posts), Party rules, shared party names with the Ledger, "Ask client" about one statement
  line (reasons per line) and about all Suspense lines (`/api/data-entry/ask-suspense`, rate-limited, preview mode).
- **AC:** unbalanced voucher refused; posting into closed FY refused; number sequence has no gaps/duplicates under
  concurrency; GST split correct intra/inter-state; TB balances; BS balances incl. P&L A/c; payroll PF on earned Basic;
  unmapped deduction refused; employer PF run posts balanced.

### 4.8 autoBooks — Ledger → Books vouchers
- Worker `books-sync` (debounced 15 s via `scheduleBooksSync`; `books-sweep` every 10 min; Redis lock
  `books-lock:<clientId>` PX 15 min NX, busy → re-enqueue after 20 s) runs `autoBooks.syncClientToBooks`.
  `clients.books_auto_post=false` turns it off for a client.
- Creates the Books company if missing (space `auditos`, named after the client, books begin at the FY of the oldest
  entry) and financial years as needed; syncs bank openings (account opening, else earliest statement's).
- Takes every Ledger entry that is not rejected / duplicate / needs_review / failed and has amount + date; builds rows
  in the AuditOS import format (`buildAuditosRows`); imports ledgers first, then each voucher in its own transaction.
- **Posting rules, in order:** caption names a ledger → that ledger; known party → settles that party; statement line
  with no proof → narration rule (charges, interest, GST/TDS, cash Contra, rent, salary, …) else **Suspense A/c**;
  other money out → Sundry Expenses (Indirect Expenses); other money in → Sundry Debtors. Category / tax (`toLedger`) /
  loan overrides win. Money out → Payment, in → Receipt, bank↔cash pair → one Contra.
- **Invoice vouchers:** Sales: Dr Customer, Cr Sales + Output GST. Purchase: Dr Purchases (or Fixed Assets) + Input GST,
  Cr Supplier. Credit note: Dr Sales + Output GST, Cr Customer. Debit note: Dr Supplier, Cr Purchases + Input GST.
  Payment records settle bills (bill-wise allocation never over-settles).
- Each entry posted once (`de_capture_postings`, auto, fingerprint). Edited entry → old voucher cancelled and reposted;
  entry leaves the Ledger → auto voucher cancelled; an existing matching voucher is linked not duplicated; vouchers a
  person posted or changed are never touched (posting → `failed` with reason); refused imports kept as `failed` and
  retried. `suspenseEntries()` lists Suspense lines for follow-up with the client.
- **AC:** re-running sync is idempotent; editing an entry reposts exactly one voucher; unexplained bank lines land in
  Suspense; TB from Books equals the expected TB of the acceptance pack.

### 4.9 Review queue and holds
- **Hold kinds** (`holdKind(flags)`, priority Review → Recheck → Correction):
  - **Review** — only handwritten bills, suspected edits, possible duplicates (flags HANDWRITTEN, EDIT_SUSPECTED,
    DUP_IMAGE_SIMILAR, POSSIBLE_SAME_PAYMENT) and maker-checker. A person must interpret it.
  - **Recheck** — printed but a value cannot be read (UNREADABLE_PART, LOW_CONF_FIELD, AMOUNT_MISSING, BILL_TOTAL_MISSING;
    document-level: blurred, unreadable, critical part lost). Action: ask the client for a clearer copy.
  - **Correction** — figures that don't hold together: every other critical flag (INVOICE_TAX_MISMATCH, GST_SPLIT,
    GST_TYPE_WRONG, INVOICE_NO_MISSING, PARTY_MISSING, INVOICE_SIDE_UNCLEAR, LINES_NOT_TOTAL, AMOUNT_RANGE, UTR_*,
    DATE_FUTURE, STATUS_NOT_SUCCESS, MULTI_TXN, MULTI_TOTAL, MULTI_AMOUNT, DIRECTION_GUESSED).
  - `holdReason()` gives the winning group's issues in words.
- **Sure items never enter Review.** `/review` shows only Review holds (`needs_review` and not held elsewhere, unless a
  person already touched it); Recheck/Correction items wait on their document stage or are labelled in the Ledger.
- **Review screen** (≤ 500 items, newest first, filter by client / flag / sort). Desktop split view (proof 55 %,
  fields 45 %); mobile stacked with swipe right = approve, left = skip (undo toast):
```
┌──────────────────────────────────────────────────────────────────────────┐
│ Review · 14 left        Client: All ▾   Flag: All ▾        3 of 14 ◂ ▸     │
├───────────────────────────────┬──────────────────────────────────────────┤
│  PROOF (image / PDF / message)│ Ravi Textiles · posted by Suresh · 10:44 │
│  zoom / rotate / fit          │ Amount      [ ₹3,200.00     ] ● 0.99     │
│                               │ UTR         [ 3301 9876 543_ ] ● 0.71    │
│                               │             ⚠ UTR_FORMAT: 11 digits       │
│                               │ Date, Provider, Status, Payer, Payee, VPA │
│                               │ Remarks · bill fields panel for bills     │
│                               │ [W Ask in group ▾]                        │
│                               │ [R Reject] [D Duplicate] [A Approve]      │
└───────────────────────────────┴──────────────────────────────────────────┘
```
  Confidence dot: ≥ 0.9 neutral, 0.7–0.9 amber, < 0.7 red. Flagged fields highlighted; **E** focuses the flagged field
  (no auto-focus — it swallows single-key shortcuts); E → type → Enter approves. Re-read with the stronger model.
  "Is this the same payment?" panel for possible duplicates. Edits write `transaction_edits` rows.
- **AC:** approve / edit (edit row) / reject / duplicate via e2e; keyboard-only review of 5 items; each hold kind
  routed as specified; a handwritten bill never appears in the Ledger before review.

### 4.10 Client reports and share links
- `/reports`: one row per client; create link: **live** or **frozen snapshot** (append-only, versioned), optional 4-digit
  PIN (argon2; 5 tries / 15 min per token+IP → 429), expiry 7/30/90 days, show proofs, allow period change. Token = 32
  random bytes base64url; only sha256 stored (`token_enc` keeps one copyable live link per client); raw shown once; Copy
  / Turn off link / New link; revoke; new snapshot version.
- Public `/c/[token]` (outside the app shell, light theme, noindex, no-referrer, no-store; never reveals whether a token
  was revoked, expired or never existed → "no longer active"): PIN form, KPIs, charts, Missing proof first, Proof not
  found in bank, Matched (collapsed), bank tabs, proofs only via `/c/[token]/p/[captureId]` and only this report's, live
  refresh every 30 s, view count; or the read-only Books client dashboard for that company (`/c/[token]/dashboard`, own
  sandbox CSP).
- **PDF:** pdfkit + bundled Noto Sans (₹), vector donut/bars, tables, page-numbered footer, snapshot badge; built on
  demand by `/api/reports/[id]/pdf` and `/c/[token]/pdf` if not ready (same function as the worker job).
  `REPORT_FONT_DIR` can point at fonts in a container; fonts are committed with the code.
- **Post to group** (`sendText`) and **Send PDF** (`sendMedia`) — human click, shared 20/group/day limit, audited.
- **AC:** PIN lockout 401×5 → 429; own proof 200 / other firm's 404; revoke → "no longer active"; PDF shows ₹ and page numbers.

### 4.11 Exports (one Excel per WhatsApp group)
- **Download this group** (one .xlsx); **Download all groups** (one ZIP, one .xlsx per group with activity; empty groups
  skipped and listed in `_index.xlsx`); **Scheduled** (e.g. 1st of every month, all groups, email the link). Client-level
  workbook (Group column) and CSV also available.
- Names: `{YYYY-MM}_{GroupName}_{shortGroupId}.xlsx` (strip emoji and `\ / : * ? " < > |`, spaces → `-`, ≤ 60 chars,
  4-char short id prevents collisions); ZIP `{YYYY-MM}_{FirmSlug}_all-groups.zip` with `_index.xlsx` (group, client,
  file, rows, total in, total out, needs-review count).
- Worker streams each workbook (exceljs streaming writer) and the ZIP (archiver) straight to storage; live progress via
  SSE ("Building 23 of 41 groups"). Each export is a new row/file (earlier downloads stay valid).
- Sheets: header block rows 1–3 on every sheet (firm, group, client, period, generated-at, "Generated by LedgerLens",
  **Open this ledger in LedgerLens** link, **Open WhatsApp group** `https://chat.whatsapp.com/{inviteCode}` only when the
  number is group admin **and** the firm setting "Include WhatsApp group link in exports" is ON — default OFF, since the
  invite link lets anyone join). **Ledger**: Date, Time, Amount (numeric ₹), Direction, UTR (text, never scientific),
  Provider, Payer, Payer VPA, Payee, Payee VPA, Remarks, Status, Review state, Recon state, Posted by, link columns.
  **Summary**: totals in/out, counts by provider / review / recon state. **Exceptions**: needs review, rejected,
  duplicates, unmatched both ways. **Audit trail**: edits in the period. Frozen header, autofilter, `₹#,##,##0.00`,
  Indian dates.
- Per-row links: **Screenshot** `View` → `{APP_URL}/r/{shortId}` (permanent; login + firm check, then a fresh 5-min
  signed URL; never raw storage URLs); **Record** `Open` → `{APP_URL}/t/{id}`; **Sender** → `https://wa.me/{phone}` only
  when the phone is known (`@lid` → name only); **Message ref** text "28 Oct 2026, 10:44 · "Inv 2231"". WhatsApp cannot
  link to one message — do not attempt workarounds. Optional "Embed thumbnails" (96 px; warn +15–30 KB/row).
- Exports page: period, per-group rows (rows, total in, review count with `!`), confirm dialog when rows still need
  review ("export anyway — they go to Exceptions — or review first?"), History (≤ 50) and Schedules tabs.
  Downloads: `/api/exports/{id}/download` sign-in protected, other firm → 404.
- **AC:** 3 groups (one with emoji and `/`, two with the same name) → 3 distinct sanitized names + `_index.xlsx`; file
  rows/totals = app numbers; empty group skipped and listed; 100 groups × 500 rows < 512 MB RSS; schedule "now" → email
  with link; other firm cannot download; logged-out link → sign-in; link still valid after 30 days.

### 4.12 "Ask in group" (WhatsApp replies)
From Review, the entry page, Tally and Suspense: send a reply **in the original group quoting the original message**
(Evolution `sendText` with `quoted.message` = stored raw message; without it Evolution silently sends unquoted). Preset
messages editable per firm: *Cropped — resend full screenshot* · *UTR not visible* · *Payment shows pending/failed —
confirm status* · *Duplicate — already received*. Always a manual click; **20 replies per group per day** (21st → 429);
audited and shown in the entry's history. A resend posted as a reply to the bot's message links as `resubmission_of`.
Unavailable while disconnected.

### 4.13 Book converter
`/book-converter` hub with `/sales`, `/purchase`, `/day-book`: invoice converter (drop a folder of invoices → read →
XLSX in register format) feeding the Books Excel import.

### 4.14 Dashboard, Clients, Settings
- **Navigation:** Home · Review · Ledger · Bookkeeping · Statements · Tally · Reports · Clients · Exports · Settings, plus
  Books and Data entry; badges on Review / Statements / Tally; notifications bell (clients with bank lines missing
  proof). Desktop sidebar 240 px; tablet 64 px icon rail; mobile bottom tabs (Home, Review, Ledger, Bookkeeping, More).
  `⌘K` command palette.
- **Dashboard `/dashboard`** (`/` is the marketing page): period numbers (captured, auto-approved %, needs review — the
  one accent, missing proof, unmatched), live capture feed (SSE, aria-live, 1-second accent-tint pulse on new rows,
  disabled under reduced motion), 30-day volume chart, WhatsApp status, AI usage "≈ $X on your Anthropic account".
- **Clients `/clients`** — **a table** (stat tiles, search + count, bordered sortable table: client, groups, captures
  this month, review, last capture; default sort most captures this month → recent activity → A–Z). Tabs All /
  Duplicates (name match ignoring case/spaces + "possible") / Removed (archived). Client detail tabs: Overview, Ledger,
  Groups, Statements, Photos (uploads / other images), Client Documents, Exports, Settings (books auto-post toggle).
  `/clients/groups` maps groups (table: group, client dropdown with "+ Create client" / "— Not a client —", capture toggle;
  "Auto-create one client per group" ON).
- **Settings:** Firm profile · Members & roles · WhatsApp (connect, reconnect, QR, disconnect) · **API keys** (Anthropic
  required, Resend + From optional; checked live — Anthropic list models, Resend list domains — before saving; stored
  AES-256-GCM; write-only; only a `…WXYZ` hint shown; saving releases everything `awaiting_key`) · Extraction (auto-approve
  threshold 0.80–0.99, max amount, react-in-group toggle) · Data retention (images 6/12/24/84 months; ledger kept) ·
  Security (2FA, change password) · Audit log (latest 300) · usage.
- **System states on every screen:** loading skeleton, instructive empty state (what to do next + one button), error
  (retry + support + Sentry event id), offline banner, WhatsApp disconnected banner, licence-suspended / awaiting-key banner.

### 4.15 Platform admin console (`/admin`)
Non-admins get **404** for every `/admin` page and `/api/admin/*` route.
- **Overview:** users, firms, connected numbers, screenshots read this month, growth chart, recent admin activity.
- **Approvals.** **Users:** search/filter (admins, banned, pending, not in any firm); create user (password or emailed
  set-password link; optionally add to a firm with a role); edit name/email, platform role, ban (reason/duration — signs
  out, blocks sign-in) / unban, set password, email reset link, sign out everywhere, memberships (add, change role,
  remove), delete. Admins cannot ban, demote or delete themselves.
- **Firms:** search, create a firm for an existing user (owner), rename, members, licence suspend/reactivate
  (`ll_admin_set_firm_status`, logged in the firm's audit log), AI-key status, usage and AI cost, read-only "view as"
  (impersonation, logged), delete (type the exact name; removes all data and stored files).
- **Audit log:** platform actions (`audit_log.firm_id` null via `ll_platform_audit`); member changes also written to the
  firm's own log.
- **System:** Database health (§10.4), queues + Bull Board (`/admin/queues`), feature flags, Sentry test (`/api/admin/sentry-test`).
- Cross-firm reads only through narrow SECURITY DEFINER functions; per-firm writes run under that firm's RLS context.

### 4.16 Marketing site
`/` landing (pitch, "Add one number to your client's WhatsApp group. Get a reconciled ledger at month end."; live
product mock feed; How it works ① Connect number ② Map groups ③ Review exceptions ④ Export; why auditors trust it:
image evidence · edit history · bank reconciliation · duplicate detection · data stored in India), `/pricing` (one-time
licence from `brand.ts`, no subscription cards), `/security`, `/faq` (honest WhatsApp linked-device risk note),
`/privacy`, `/terms` (placeholders until a lawyer reviews them). Mobile: single column, sticky bottom CTA. Lighthouse
mobile targets: Performance ≥ 90, Accessibility ≥ 95, Best Practices ≥ 95, SEO ≥ 95.

### 4.17 Design system — "Ledger & Brass"
Principle: precision over decoration, information first, **one accent per screen** for the single most important action
or figure. Use the tokens (`frontend/ui/src/tokens.css`) only — **never hard-coded colours, never indigo/purple**. Do not
change the palette or any page's UI unless the owner asks.
```css
:root {            /* light */
  --bg:#F4F1E8; --surface:#FFFEFA; --surface-2:#EDE9DC; --line:#E1DCCB; --line-strong:#C9C1AA;
  --text:#13201C; --text-2:#3B4842; --text-3:#59665F;
  --gold:#0B6B66; /* brand teal ink — the accent */ --gold-ink:#074B47; --gold-tint:#E1EFEB; --on-brand:#FFFFFF;
  --brass:#B8862B; --link:#0B6B66;
  --hero: linear-gradient(120deg,#FBF4E2 0%,#F3E6C6 100%); --hero-fg:#13201C; --hero-muted:#5A5140; --hero-accent:#8A5A0B;
  --hero-panel:rgba(255,255,255,.55); --hero-line:#E3D3AC; --hero-track:#E8DAB6; --hero-btn:#0B6B66; --hero-btn-fg:#FFFFFF;
  --ok:#2C7A3B; --ok-tint:#E8F3E5; --warn:#9A5A06; --warn-tint:#FBF0DA; --bad:#B3261E; --bad-tint:#FBEAE7; --info:#1E5AA8; --info-tint:#E7EEF8;
  --chip-indigo:#0B6B66; --chip-indigo-bg:#E1EFEB; --chip-green:#2C7A3B; --chip-green-bg:#E8F3E5; --chip-amber:#A76B12;
  --chip-amber-bg:#FBF0DA; --chip-rose:#B4234F; --chip-rose-bg:#FBE8EE; --chip-sky:#1E5AA8; --chip-sky-bg:#E7EEF8;
  --nav-bg:#0E2826; --nav-bg-2:#173735; --nav-line:#1D3F3C; --nav-text:#D3E3DE; --nav-muted:#93B0A9; --nav-active:#FFFFFF;
  --nav-accent:#E5B24E; /* brass */
  --radius-sm:8px; --radius:14px; --radius-lg:18px; --ease:cubic-bezier(.2,.7,.2,1); --dur:160ms;
  --font-ui:"Manrope","Inter",system-ui,sans-serif; --font-num:"IBM Plex Mono","JetBrains Mono",ui-monospace,monospace;
  --shadow-card:0 1px 0 rgba(19,32,28,.04),0 2px 6px -2px rgba(60,48,20,.10); --shadow-overlay:0 16px 36px -8px rgba(19,32,28,.22);
}
:root[data-theme="dark"] {
  --bg:#0C1514; --surface:#122020; --surface-2:#182A29; --line:#22383A; --line-strong:#33504C;
  --text:#FFFFFF; --text-2:#E3EBE7; --text-3:#B6C6C0; --gold:#0F7A72; --gold-ink:#8FDDD0; --gold-tint:#0F2E2B; --link:#7FD4C8;
  --hero:linear-gradient(120deg,#2A2416 0%,#1A1D16 100%); --hero-fg:#F3EEE0; --hero-muted:#C9C0A8; --hero-accent:#E5B24E;
  --hero-btn:#E5B24E; --hero-btn-fg:#241C0B;
  --ok:#5FD08A; --ok-tint:#0B2A18; --warn:#F2B950; --warn-tint:#2B1F07; --bad:#F58A7E; --bad-tint:#2E1210; --info:#7FB2F0; --info-tint:#0D2238;
  --nav-bg:#07100F; --nav-bg-2:#122020; --nav-line:#1A2D2B;
  --shadow-card:0 1px 2px rgba(0,0,0,.45); --shadow-overlay:0 14px 34px rgba(0,0,0,.55);
}
```
Token names `--gold*` = brand, `--nav-*` = sidebar, `--brand-grad`/`--brand-grad-fg` = primary-button gradient,
`--page-glow`/`--grid` = page background. Theme follows the system by default; user toggle (light/dark/system) persisted
per user (`ll_theme` cookie read on the server sets `data-theme`, so no inline script and CSP stays nonce-only).
- **Fonts** (next/font): Manrope (body), Bricolage Grotesque (h1, h2), IBM Plex Mono (numbers, `tabular-nums`, amounts
  right-aligned). UTR shown in groups of 4 (`3301 1234 5678`); copy button copies raw digits. Dates like `02 Dec 2026`.
- Type scale: display 56/600/1.05 (mobile 36), H1 24/600, H2 18/600, body 15/400/1.55, small 13/500, micro 12/500
  (uppercase only for column headers, +0.04em).
- Layout: 4 px grid (4, 8, 12, 16, 24, 32, 48, 64); content max 1280 px; tables may go full-bleed; shadows only on overlays.
- Responsive: < 640 mobile (top bar + bottom tabs, tables become cards, filters in bottom sheet, full-screen swipe review);
  640–1023 tablet (icon rail, priority columns, 50/50 review); ≥ 1024 desktop (sidebar, full tables, 55/45 review,
  shortcuts). Touch targets ≥ 44 px; no horizontal scroll at 360 px; test 360, 390, 768, 1024, 1440, 1920.
- Components (`frontend/ui`): Button (primary, accent, secondary, ghost, danger), Input, Select, Combobox, DateRange,
  Badge/Chip, Card, Stat, DataTable, MobileCardList, Sheet, Dialog, Toast, Tabs, Segmented control, EmptyState,
  Skeleton, ImageViewer (zoom/rotate/pan), FieldWithConfidence, KeyboardHint, UsageMeter, QRPanel, StepWizard,
  CommandPalette, PeriodPicker. `/ui-kit` shows all in light and dark.
- Motion: 160 ms hover/focus/expand; list fade-in 120 ms staggered ≤ 6; no bounce/parallax; skeletons for every async
  region (never a blank screen or full-page spinner).
- Accessibility: WCAG 2.2 AA contrast both themes (4.5:1 on all paper/tint surfaces), visible focus ring
  (`2px var(--text)`, offset 2), everything keyboard-reachable, axe 0 serious/critical violations.

---

## 5. Accounting rules (summary of everything the code must respect)

1. **Two books, one truth.** The Ledger (`transactions`) is the verified list of money events with proofs. Books
   (`de_*`) is the double-entry record generated from the Ledger by autoBooks plus what people post by hand.
2. **Ledger entries are only created from:** WhatsApp/uploaded proofs (screenshots, bills, texts), post-purpose
   documents (invoices, bills, credit/debit notes), cash payments and cash-book rows, unexplained or invoice-matched
   bank statement lines, and manual entries. Every entry has an origin (CHECK `txn_capture_unless_manual`).
3. **Registers, GSTR-1/2B/3B, TDS papers and party statements only reconcile** with the Ledger; they never create entries.
4. **Bank payments only match their bank line** (pending until the statement arrives, held if the covered statement
   lacks it). **Only cash payments create entries.** The bank statement is the truth for bank money.
5. **One payment = one entry**, any number of proofs. Bank↔cash transfers are one pair (`transfer_id`) and one Contra.
6. **Direction:** sale and purchase return = inflow; purchase, sale return, expense = outflow. Credit/debit notes printed
   in minus figures are taken as absolute values with the return kind carrying the direction.
7. **Calculation tolerance:** ₹1 (100 paise) or the printed round-off, whichever is larger; discount, other charges and
   tax-inclusive pricing are allowed (§4.4.3). Books voucher round-off ≤ ₹1.
8. **GST:** intra-state CGST = SGST (half rate each); inter-state IGST; place of supply decides; reverse charge skips the
   type check; GSTIN format checked; state codes 01–38. Input GST on purchases, Output GST on sales; notes reverse them.
9. **Cash over ₹10,000** paid to one party in a day is flagged (sec. 40A(3)) as a warning.
10. **Tax challans** post to GST Payable / TDS Payable / Advance Income Tax / Income Tax Paid / Taxes Paid.
11. **Loans:** disbursal = Dr Bank (net) + Dr Loan Processing Charges + Dr Input CGST/SGST on fee, Cr Loan A/c; EMI =
    Dr Loan A/c (principal) + Dr Interest on Loan, Cr Bank. Amounts must add up or the paper is held.
12. **Openings:** from TB / balance sheet / opening balances / debtors / creditors lists dated the day before books
    begin; P&L balances fold into Profit & Loss A/c; unbalanced TB held; a later-dated list reconciles, never sets.
    Bank opening = earliest statement's derived opening unless a person typed one.
13. **Unexplained bank lines** go to **Suspense A/c** (Books) and are followed up with the client.
14. **Fallback heads:** other money out → Sundry Expenses (Indirect Expenses); other money in → Sundry Debtors.
15. **Fixed asset bills** debit Fixed Assets, not Purchases.
16. **Payroll:** "% of Basic" heads on earned Basic after LOP; PF wage ceiling; ESI within limit; deductions must have a
    ledger; employer contributions Dr expense / Cr payable; one voucher through Salary Payable.
17. **Vouchers:** balanced, positive amounts, open FY, not before books begin, gap-free numbering per type, cancel
    keeps the number, every alteration keeps a revision. A person's voucher is never changed by automation.
18. **Closed years** cannot be posted, altered or cancelled; opening imports into a closed FY are skipped with a note.
19. **Inventory** valued at average cost held; closing stock enters P&L and Balance Sheet.
20. **Outstandings** are bill-wise with ageing (not due, 0–30, 31–60, 61–90, 90+); allocations never exceed their line.

---

## 6. Validation, duplicates and hold routing

### 6.1 Flag codes (`core/validate.ts`)
| Code | Rule | Severity |
|---|---|---|
| AMOUNT_MISSING | amount absent/unparseable | critical |
| AMOUNT_RANGE | amount ≤ 0 or > firm max (default ₹1 crore, firm-configurable) | critical |
| UTR_FORMAT | UTR present but not exactly 12 digits | critical |
| UTR_MISSING | no UTR and no upi_txn_id (screenshots) | critical |
| DATE_FUTURE | txn_at > message_ts + 10 min | critical |
| DATE_STALE | txn_at older than message_ts − 45 days | warning |
| DATE_MISSING | no parseable date (falls back to message/received time) | warning |
| STATUS_NOT_SUCCESS | txn_status ≠ success | critical |
| LOW_CONF_FIELD | any critical field confidence < 0.85 | critical |
| VPA_FORMAT | VPA fails `^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z]{2,64}$` | warning |
| MULTI_TXN / MULTI_TOTAL / MULTI_AMOUNT | more than one transaction / total / amount visible | critical |
| EDIT_SUSPECTED | issues contains edited_suspected | critical |
| DIRECTION_GUESSED | direction could not be read | critical |
| BILL_TOTAL_MISSING, INVOICE_TAX_MISMATCH, INVOICE_NO_MISSING, PARTY_MISSING, INVOICE_SIDE_UNCLEAR, GST_SPLIT, GST_TYPE_WRONG, LINES_NOT_TOTAL, UNREADABLE_PART, HANDWRITTEN, POSSIBLE_SAME_PAYMENT, DUP_IMAGE_SIMILAR | see §4.3–4.4 | critical |
| GSTIN_FORMAT, CASH_OVER_LIMIT | see §4.4.3 | warning |
| DUP_UTR | UTR already on a live entry in the firm | → duplicate |
| DUP_IMAGE | same sha256 within 90 days | → duplicate |
Warnings show as chips and never block auto-approve. Critical → held, routed by `holdKind` (§4.9).

### 6.2 Auto-approve decision
All critical checks pass **and** overall confidence ≥ firm threshold (default 0.90) → `auto_approved` → Ledger → Books.
Else one fallback-model retry; still failing → held with the best attempt and its flags.

### 6.3 Duplicates
- **Exact file:** same sha256 within 90 days (captures ↔ client documents both directions) → duplicate, no AI call.
- **Near-duplicate image:** pHash (64-bit DCT on 32×32 grayscale) Hamming ≤ 4 counts **only if** the new proof has no
  readable UTR **and** the candidate's amount is equal **and** the date-time matches to the minute (or this date was
  unreadable) → DUP_IMAGE_SIMILAR → Review. (Plain pHash flagged ~75 % of real receipts because apps share templates;
  recurring equal amounts on different days are not duplicates.)
- **UTR:** exactly 12 digits; taken from bank narrations only with a UPI marker (e.g. `UPI/330112345678/...`). Unique
  index excludes duplicate and rejected rows (a failed payment must not block the real one).
- **Invoices:** `sameInvoice` (§4.4.3). **Bank lines:** `line_hash`. **Cash book rows:** row key. **Imports:** voucher
  fingerprint classification.

### 6.4 Parsing utilities (unit-tested, ≥ the counts shown)
- `parseInrToPaise("₹1,23,456.50") → 12345650`: ₹, Rs, INR, Indian and western grouping, no decimals, minus signs,
  Dr/Cr suffixes (≥ 25 cases; current suite 33).
- `parseUpiDate(str, tz='Asia/Kolkata')`: ≥ 12 formats from GPay/PhonePe/Paytm/BHIM/bank apps (current suite 21).
- `extractUtrFromNarration(narration)` with fixtures for ≥ 4 banks (HDFC, SBI, ICICI, Axis, Kotak, BoB).
- Statement date formats, header fingerprinting, `orderByRunningBalance`, state codes, GSTIN, business-name matching,
  bill-number normalisation, Tanglish text rules (63+ tests).

---

## 7. AI usage and cost rules

- **Readers (and only these use AI):** capture extractor (`record_upi_transaction`, classifies + reads screenshots and
  bills, PDFs as `document` blocks), document sorter (`record_document`), invoice reader (`record_invoices`), facts
  readers (`record_<kind>`: payment, gst, tds, party statement, challan, loan, balances …; max_tokens 16k, text clipped to
  60k chars), statement extractor (scanned/photo statements). Text messages, matching, merging, tally, posting, reports
  are deterministic code with no AI cost.
- **Models:** `ANTHROPIC_MODEL_PRIMARY` (default `claude-haiku-5-5`) for captures and sorting; `ANTHROPIC_MODEL_FALLBACK`
  (default `claude-sonnet-5-5`) for the capture retry, invoices, facts and statements; `ANTHROPIC_MODEL_STATEMENT`
  optional override for statements.
- **Tool use:** strict tool schemas; `tool_choice: auto` with `disable_parallel_tool_use` and the rule "no tool call =
  permanent error" (current models reject forced tool choice with extended options; the sorter may force its tool);
  `output_config.effort: 'low'` for captures; results always validated with zod.
- **Prompt caching:** ephemeral `cache_control` on the system prompt and tool definitions.
- **Cost guardrails:** normalise images (≤ 2000 px, JPEG q85) before sending; Haiku first, Sonnet only on failure for
  captures (expected well under 10 %); skip AI entirely for exact duplicates, blurred photos, unreadable formats and
  spreadsheets that a column reader can read; never re-read a parsed statement (cache).
- **Metering:** `usage_counters` per firm per month (calls per model, `ai_cost_micro_usd`) from token usage with prices
  from one price table in `core/extractor.ts` (input / output / cache-read / cache-write per model, stored as integer
  micro-USD; current values haiku 100k / 500k / 10k / 125k, sonnet 2M / 10M / 200k / 2.5M — keep them in sync with
  Anthropic's published prices). Firms see "AI usage this month · ≈ $X
  on your Anthropic account" on the dashboard; platform admins see per-firm cost. There is no spend cap (firms set
  limits in the Anthropic console).
- **BYOK:** keys verified live before saving, AES-256-GCM encrypted, never returned (hint only). No key or suspended
  licence → `awaiting_key` (captures, statements) or needs_check/held "No AI key (Settings → API keys)" (documents);
  one reminder email per day; saving a key re-queues everything.
- **Mock readers:** `EXTRACTOR=mock` reads a JSON payload embedded in the file — PNG tEXt `ll-mock` / JPEG COM
  `ll-mock:…` (`writeMockPng`, `mockpng.ts`), PDF Info `/Subject` or `/Keywords` (`mockpdf.ts`). Per-model variants
  `{default, "<model>": …}` let tests exercise the fallback. Facts mocks `{"<kind>": {...}}`, invoice mocks
  `{invoices:[…]}`. No payload → not a payment / `other`. Demo files carry "DEMO RECEIPT · NOT A REAL PAYMENT"; real
  receipts are never edited. Mock is refused when `APP_ENV=production`.
- **Capture extractor system prompt (cache this block):**
```
You read Indian UPI payment screenshots (Google Pay, PhonePe, Paytm, BHIM, and bank apps) and bills for an audit firm.
Record exactly what is visible by calling the tool. Rules:
- Copy values exactly as displayed. Do not calculate, convert, or reformat amounts or dates.
- UTR is the 12-digit number labelled "UTR", "UPI Ref No", "UPI Reference ID" or, in some apps, "UPI transaction ID"
  when it is 12 digits. If an alphanumeric transaction ID is also shown, put it in upi_txn_id.
- If a field is not visible, cropped, or masked, return null. Never guess. Lower the field confidence when unsure.
- txn_status: "success" only if the screen clearly shows a completed/successful payment.
- Classify document_type: payment_screenshot | bill | bank_statement | other (chat, photo, anything else).
- If more than one transaction is visible, add "multiple_transactions" to issues and record the most prominent one.
- If fonts, alignment, or spacing look inconsistent in a way that suggests editing, add "edited_suspected".
- screenshot_perspective: "sender" if money was paid/sent by the phone owner, "receiver" if received.
- Confidence values are 0.0–1.0 and reflect how clearly the value is readable.
```
- **Capture tool fields:** document_type, is_payment_screenshot, bill{…}, provider (gpay|phonepe|paytm|bhim|bank_app|
  other), txn_status, amount (string as shown, e.g. '1,250.00'), txn_datetime (as shown, e.g. '27 Oct 2026, 4:12 pm'),
  utr, upi_txn_id, payer/payee {name, vpa, account_masked, bank}, remarks, screenshot_perspective, field_confidence
  {amount, utr, txn_datetime, payer, payee, txn_status}, issues [cropped, blurry, multiple_transactions,
  edited_suspected, non_english, …].

---

## 8. Email and notifications
Email provider `EMAIL_PROVIDER=resend|smtp|log` (Mailpit locally). Platform sender for sign-in/approval emails; a firm's
own Resend key + From address (optional) for its emails. Templates (React Email): sign-in/magic link, reset password,
invite, set-password link, approval request to admins, approval result, WhatsApp disconnected, daily "add your AI key"
reminder, scheduled export ready (sign-in-protected download link), backup / restore-test failure and data-check
findings to platform admins. SSE (`/api/live`, Redis pub/sub) pushes captures, QR updates, export progress and badges.

---

## 9. Security, privacy, RLS and audit

- **Tenant isolation:** every query runs in `withFirm(firmId, tx => …)` which sets `app.firm_id` transaction-locally
  (`set_config(…, true)`), with retry on transient DB errors. `rls.sql`: one `tenant_isolation` policy
  `firm_id = ll_current_firm()` (USING + WITH CHECK) on every tenant table and every `de_*` table; `firms` uses
  `id = ll_current_firm()`; no firm set → no rows. Roles: `ll_owner` owns the schema and runs migrations
  (`DATABASE_ADMIN_URL`); `ll_app` (NOBYPASSRLS, not owner) is used by web and worker (`DATABASE_URL`). RLS is ENABLED,
  **not FORCED** (FORCE breaks the SECURITY DEFINER lookups).
- **Definer functions** (search_path public, narrow, ids only where possible): `ll_user_memberships`,
  `ll_wa_connection_lookup`, `ll_invite_lookup`, `ll_create_firm`, `ll_list_firm_ids` (cron fan-out),
  `ll_admin_firm_overview`, `ll_admin_set_flag`, `ll_admin_firm_exists`, `ll_admin_set_firm_status`,
  `ll_admin_user_memberships`, `ll_admin_user_firm_summary`, `ll_admin_platform_stats`, `ll_platform_audit`,
  `ll_admin_platform_audit`, `ll_admin_delete_firm`, `ll_share_link_lookup`. Admin authorisation is checked in the app.
- **Append-only:** UPDATE/DELETE revoked from `ll_app` on `transaction_edits`, `audit_log`; snapshots append-only;
  `ops_runs` owner-only.
- **Cross-tenant test:** firm A's user requesting firm B's `/clients/{id}`, `/t/{id}`, `/r/{id}`, exports, APIs → 404
  (never reveal existence); raw SQL with A's `app.firm_id` selecting B's rows → 0 rows; WITH CHECK blocks writes.
- **Files:** private buckets; access only through permission-checked routes issuing 5-minute signed URLs; never public
  URLs; never raw storage URLs in Excel.
- **Secrets:** Evolution webhook secrets, firm API keys, invite codes, PDF passwords, share tokens encrypted at rest
  (AES-256-GCM, `ENCRYPTION_KEY`, 32-byte base64). **Never change `ENCRYPTION_KEY` after first use** (stored keys become
  unreadable). `.env` never committed; env validated with zod at boot (fail fast).
- **Webhooks:** Evolution shared secret header (constant-time), idempotent.
- **Headers** (`proxy.ts` + Caddy): per-request CSP nonce (`script-src 'self' 'nonce-…' 'strict-dynamic'`, img-src
  includes the S3 public origin, `form-action 'self' https://accounts.google.com`, **`frame-ancestors 'self'`** so the
  in-app PDF viewer can embed same-origin PDFs, `upgrade-insecure-requests` outside dev), X-Frame-Options SAMEORIGIN in
  Next / DENY at Caddy, nosniff, Referrer-Policy strict-origin-when-cross-origin, Permissions-Policy, HSTS (not in dev).
  `/c/*`: no-referrer, noindex, no-store. Proxy matcher skips `/_next/` (all of it — otherwise dev hot-reload breaks),
  `api/webhooks`, `api/health`, `admin/queues`, prefetches. `next.config.ts`: standalone, `proxyClientMaxBodySize`
  large enough for uploads (101 MB), `poweredByHeader` off.
- **Rate limits:** login 5/min/IP+email; share PIN 5 tries/15 min; Ask-in-group / Post / Send PDF 20 per group per day;
  Ask-suspense per hour; captures 60 per group per minute.
- **Audit log:** logins, role and membership changes, approvals, edits, review actions, manual match/unmatch, exports,
  evidence views, statement removal, account auto-create, document reconciliations, transaction explained, books begin
  moved, Ask/Post/Send, impersonation, licence status, deletions.
- **Data location and DPDP Act 2023:** host VPS and storage in an India region; disclose that files are processed by
  Anthropic's API (sub-processor) under the firm's own key; purpose limitation (bookkeeping only); firm-configurable
  image retention with automatic deletion (ledger rows kept); data export and account deletion on request; breach
  runbook (§10.6); lawyer review of Terms, Privacy Policy and DPA before launch. Firms are data fiduciaries for their clients.

---

## 10. Deployment and operations

### 10.1 Run locally (fresh machine; AI and email are mocked)
0. Install Docker (≥ 4 GB memory), Node.js 24, pnpm via `corepack enable`, PostgreSQL client tools ≥ 16 (`pg_dump`,
   `pg_restore`; without them the backup line on Database health turns red).
1. `cp .env.example .env`; fill `ENCRYPTION_KEY=$(openssl rand -base64 32)`, `BETTER_AUTH_SECRET=$(openssl rand -hex 32)`,
   `EVOLUTION_GLOBAL_API_KEY=$(openssl rand -hex 16)`, your email in `SUPERADMIN_EMAILS`; `pnpm install`.
2. `pnpm infra:up` → postgres :54329, redis :63799, evolution :8080, S3 :9000 (console :9001), mailpit UI :18025
   (SMTP :11025), database viewer (Adminer) 127.0.0.1:8090.
3. `pnpm db:migrate` (tables + RLS + buckets); `DEMO_RESET=1 pnpm --filter @ledgerlens/worker seed:books` (demo firm with
   clients, books, statements; `DEMO_EMAIL`/`DEMO_PASSWORD` override the demo login `demo@ledgerlens.test` /
   `demo-ledger-2026`). Seeds refuse to wipe a firm with a connected WhatsApp number unless `DEMO_RESET_FORCE=1`.
   Other seeds: `seed:demo`, `pnpm --filter @ledgerlens/modules seed:data-entry`, `demo:whatsapp [company]` (no-key demo
   through the real pipeline).
4. `pnpm dev` (web + worker) → http://localhost:3000. Stop infra with `pnpm infra:down` (data stays in volumes).
- Look at data: `pnpm db:studio` → http://localhost:8090 (System PostgreSQL, Server `postgres`, user `ll_owner`,
  password `LL_OWNER_PASSWORD`, DB `ledgerlens`; look, don't edit) or `pnpm db:studio:drizzle`. The viewer is local only.
- Root scripts: dev, build, typecheck (turbo), lint (`eslint . --max-warnings=0`), test (`vitest run`), `test:e2e`,
  format, db:migrate/generate/seed/studio, eval, infra:up/down.

### 10.2 Environment variables (names only)
Required: `APP_URL`, `NODE_ENV`, `DATABASE_URL`, `DATABASE_ADMIN_URL`, `REDIS_URL`, `ENCRYPTION_KEY`,
`BETTER_AUTH_SECRET` (≥ 32 chars), `EVOLUTION_BASE_URL`, `EVOLUTION_GLOBAL_API_KEY`, `S3_ENDPOINT`, `S3_REGION`,
`S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `EMAIL_FROM`.
Optional/defaulted: `APP_ENV` (development|staging|production — policy switch; `next build/start` always sets
NODE_ENV=production), `EXTRACTOR` (anthropic|mock), `ANTHROPIC_MODEL_PRIMARY`, `ANTHROPIC_MODEL_FALLBACK`,
`ANTHROPIC_MODEL_STATEMENT`, `EVOLUTION_WEBHOOK_BASE_URL`, `EMAIL_PROVIDER` (resend|smtp|log), `RESEND_API_KEY`
(required for resend), `SMTP_URL` (required for smtp), `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `SENTRY_DSN`,
`SUPERADMIN_EMAILS`, `LOG_LEVEL`, `TRUST_PROXY`, `DB_POOL_MAX`, `DB_STATEMENT_TIMEOUT_MS`, `DB_IDLE_TIMEOUT_S`,
`DB_CONNECT_TIMEOUT_S`, `DB_IDLE_TX_TIMEOUT_MS`, `DB_RETRY_ATTEMPTS`, `DB_APP_NAME`, `BACKUP_RETENTION_DAYS`,
`BACKUP_BUCKET`, `BACKUP_PREFIX`, `BACKUP_ENCRYPTION_KEY`, `RESTORE_SUPERUSER_URL`, `PG_DUMP`, `PG_RESTORE`,
`ADMINER_PORT`, `REPORT_FONT_DIR`. Compose also reads `LL_OWNER_PASSWORD`, `LL_APP_PASSWORD`, `POSTGRES_PASSWORD`,
`APP_DOMAIN` and the `*_PORT` variables. There is **no** platform `ANTHROPIC_API_KEY`. `loadDotEnv()` walks up to the
root `.env` except in production. Missing/invalid variable → zod error and exit.

### 10.3 Containers
- `docker/Dockerfile` (node:24-bookworm-slim + postgresql-client-16): `base → deps → build`; targets `web` (Next
  standalone), `worker` (build fails if report fonts or pdfkit/pdfjs are missing), `migrate` (drizzle migrate +
  rls.sql + buckets), `postgres` (postgres:16-alpine with the role init script baked in).
- `docker/postgres/00-roles.sh`: creates `ll_owner`, `ll_app` (NOBYPASSRLS), databases `ledgerlens` and `evolution`,
  pgcrypto, revokes public, default privileges for `ll_app`.
- `docker/docker-compose.yml`: always-on postgres:16-alpine, redis:7-alpine (AOF, noeviction), evolution v2.3.7, storage
  (rustfs 1.0.4), mailpit, adminer (127.0.0.1 only); profile `app`: migrate, web, worker, caddy:2.10 (80/443). Volumes
  pgdata, redisdata, evolution_instances, s3data, caddydata. Build context `..`.
- `docker/Caddyfile`: `{$APP_DOMAIN}`, zstd/gzip, security headers, `-Server`, `reverse_proxy web:3000` with
  `flush_interval -1` (SSE). Evolution is never exposed publicly.
- Self-hosted production: `docker compose -f docker/docker-compose.yml --env-file .env --profile app up -d`; set
  `APP_ENV=production`, a platform Resend key, `APP_DOMAIN`; the `migrate` service runs before web and worker.

### 10.4 Coolify deployment
Application → Docker Compose build pack, compose file `/docker/docker-compose.coolify.yml` (services postgres, redis,
storage, evolution, migrate, web, worker; no Caddy — Coolify's proxy; no database viewer ever), domain on the `web`
service. Build context is the repo root (`context: .`, `dockerfile: docker/Dockerfile`), no YAML anchors. Required
variables: `APP_URL`, `POSTGRES_PASSWORD`, `LL_OWNER_PASSWORD`, `LL_APP_PASSWORD`, `ENCRYPTION_KEY`, `BETTER_AUTH_SECRET`,
`EVOLUTION_GLOBAL_API_KEY`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `EMAIL_FROM`, `SUPERADMIN_EMAILS`; for real email
`EMAIL_PROVIDER=resend` + `RESEND_API_KEY`. Migrations run automatically before web/worker. Redeploy = re-apply migrations
+ RLS + restart. Fonts under `backend/worker/assets/fonts/*.ttf` must be committed.

**Prebuilt images (use this on a shared server).** Building on the server needs several GB of RAM and once ran the
shared 8 GB Coolify host out of memory. `.github/workflows/images.yml` builds the postgres/migrate/web/worker targets on
GitHub for every push to `main` and pushes `ghcr.io/digitalvetri/ledgerlens-<target>:latest` and `:<sha>`. Point Coolify
at `/docker/docker-compose.coolify-images.yml` (the same services with `image:` instead of `build:`); a deploy then only
pulls and restarts. One-time on the server: `docker login ghcr.io` with a GitHub token that has `read:packages` (the
images are private). Optional: `LEDGERLENS_IMAGE_TAG=<sha>` pins/rolls back a version; the `COOLIFY_URL`,
`COOLIFY_TOKEN`, `COOLIFY_APP_UUID` repository secrets make the workflow trigger the Coolify deploy after a push.

### 10.5 Database self-care and the "Database health" page
| When (IST) | What happens automatically |
|---|---|
| Nightly 02:00 | **Backup**: encrypted `pg_dump` (AES-256-GCM with `BACKUP_ENCRYPTION_KEY`, falls back to `ENCRYPTION_KEY`) to `${BACKUP_BUCKET:-<S3_BUCKET>-backups}/${BACKUP_PREFIX:-db/}`; keep `BACKUP_RETENTION_DAYS` (14), newest never deleted |
| Nightly 02:30 | **Data check** (changes nothing): entries without client; proofs/entries whose picture is missing; bank lines without account; duplicate bank lines; lines matched to a gone/rejected entry; statements whose running balance does not add up; (+ more as added) |
| Sunday 03:30 | **Restore test**: newest backup restored into a throwaway DB (`RESTORE_SUPERUSER_URL`), table counts compared, DB dropped |
All runs are recorded in `ops_runs`; every platform admin is emailed in plain words on failure or findings.
`/admin/system` → **Database health** (green / amber / red):
| Line | Green | Amber | Red |
|---|---|---|---|
| Database running | answers quickly | answers > 1 s | not answering |
| Size | info only | — | — |
| Nightly backup | ok < 26 h ago | none yet / > 26 h / running | last failed or none for 2 days |
| Weekly backup test | ok within 8 days | never / > 8 days | last failed |
| Nightly data check | found nothing | findings (with counts) | check could not run |
| Database updates | all migrations applied | some not applied | — |
| Slow database work | nothing slow | slow query shown | — (grey "Not enabled" fine) |
| Background jobs | none waiting/failed | some failed or > 200 waiting | queue down, 50+ failed or 2000+ waiting |
Plus stored row counts ("≈" estimates for big tables) and buttons **Run backup now** / **Run health check now**.
JSON: `GET /api/admin/db-ops`; `POST /api/admin/db-ops` `{"kind":"backup"|"health_check"|"restore_test"}`.
Slow-query history needs `pg_stat_statements` (`shared_preload_libraries=pg_stat_statements` + `create extension`);
without it, queries running > 5 s are shown. DB client: pool limits, statement / idle-in-transaction / idle / connect
timeouts, max lifetime, retry on transient errors (`withDbRetry`, also for share-link lookup and approval check).

**What to do when amber/red (plain words for operators):** DB down → restart the postgres service, check logs (disk
full is common). Backup failed → Run backup now; fix storage or missing PG tools the same day. Restore test failed →
backup now, then run `pnpm --filter @ledgerlens/db restore-test` and read the output. Entries without client → pick the
client in Review or reject. Missing pictures → entry is safe; re-attach a proof. Lines without account → open the
statement and choose the account. Lines twice → delete the extra statement. Lines matched to gone entries → Run tally.
Balance not adding up → compare with the bank's PDF; fix or re-upload. Updates not applied → `pnpm db:migrate` /
Redeploy. Slow work repeating daily → send to the technical contact. Jobs failed → Bull Board, retry; many waiting →
restart the worker.

**Restore (replaces the whole database; take a fresh backup first; keep the backup key in a password manager outside
the server — without it backups cannot be opened):**
- Local: `pnpm --filter @ledgerlens/db backup` → `fetch-backup` (lists newest first) → `fetch-backup latest restore.dump`
  → stop the app → `set -a; . ./.env; set +a; pg_restore --clean --if-exists --no-owner --no-privileges -d "$DATABASE_ADMIN_URL" restore.dump`
  → `pnpm db:migrate` (re-applies RLS + functions) → `pnpm dev` → check books → delete `restore.dump`.
  A few "already exists / does not exist" warnings are normal.
- Coolify: tell the team to stop for 15 min → Run backup now → worker service Terminal: `cd /app/backend/db`,
  `./node_modules/.bin/tsx scripts/fetch-backup.ts` (list), `… latest /tmp/restore.dump`, the same `pg_restore`, `rm` →
  Redeploy → check books → Run health check now. On the live server there is no DB viewer; raw access only via
  `psql -U postgres ledgerlens` in the postgres service terminal.

### 10.6 Runbooks
- **WhatsApp number disconnected or banned:** admins get email + global red banner (wa-health every 10 min).
  Disconnected → Settings → WhatsApp → Reconnect → scan QR. Banned → new dedicated SIM → Show QR (new instance) → add
  the number to every client group (as admin where possible) → Clients → Map groups → Refresh; groups re-map by
  `group_jid`; history, clients and books untouched. Messages posted while disconnected are not recoverable; ask clients
  to resend (Ask-in-group unavailable while disconnected).
- **Personal-data breach (DPDP Act 2023):** (1) Contain within 1 h (on-call engineer): rotate secrets that may be exposed
  (Evolution webhook secrets → reconnect instances; `BETTER_AUTH_SECRET` → invalidates sessions), revoke leaked keys
  (Anthropic, Resend, S3), block IPs at the proxy. (2) Scope from `audit_log` (logins, exports, evidence views,
  impersonation) and storage logs: affected firms, records, time window; preserve logs (copy to the backups bucket).
  (3) Notify affected firms (owners + admins) without delay — what happened, data involved, steps taken, contact — and
  the Data Protection Board of India in the prescribed form and timeline; give firms what they need to notify their
  clients. (4) Remediate: root cause, fix, regression test, written post-incident review within 7 days.

### 10.7 CI
`.github/workflows/ci.yml` on push to main and PRs: service containers postgres 16, redis 7, rustfs; checkout → pnpm +
node → `pnpm install --frozen-lockfile` → bootstrap DB roles → write env → `pnpm db:migrate` → typecheck → lint → test →
build → eval self-test (run from `backend/eval`: `tsx make-synthetic.ts && EVAL_DIR=synthetic EXTRACTOR=mock tsx run.ts`;
make sure the step's working directory is `backend/eval`). The real eval gate runs with secrets once a golden set exists.

### 10.8 Launch checklist
**Before go-live:**
- [ ] `APP_ENV=production`, platform Resend key + domain, `EVOLUTION_WEBHOOK_BASE_URL` = public HTTPS URL, Evolution
  `AUTHENTICATION_EXPOSE_IN_FETCH_INSTANCES=false`.
- [ ] Private bucket in an India-region account; `S3_PUBLIC_ORIGIN` added to CSP `img-src`.
- [ ] Backups / restore test / data check running (worker schedules) and visible green on Database health.
- [ ] Uptime check on `/api/health`; Sentry DSN; log shipping (pino JSON → Better Stack / Loki).
- [ ] Extraction eval on the real golden set **passes**; keep it in CI with secrets.
- [ ] Lighthouse mobile on the deployed HTTPS URL meets targets.
- [ ] Lawyer-reviewed Terms, Privacy Policy, DPA replace the placeholders.
- [ ] Licence wording / price in `brand.ts`.
- [ ] Digital Vetri acceptance run (§11.4) passes end to end.

**Only the owner can provide:** a dedicated SIM/phone to scan the QR (live WhatsApp gates); ~200 real anonymised UPI
screenshots with expected values + an Anthropic key (eval gate); a platform Resend key and domain, Google OAuth client,
Sentry DSN; the GitHub repository (green CI); Excel desktop/mobile and Google Sheets for manual link checks; an
India-region VPS/Coolify server and domain; the lawyer's review; licence wording/price.

**Status at last audit (2026-10-28 + later books work):** verified locally — install/typecheck/lint/build, compose
healthy, env fail-fast, UI kit and shell screenshots, cross-tenant 404/0 rows, axe 0 violations, webhook replay /
unmapped / wrong secret, parser and validator tests, duplicate detection, awaiting_key release, review e2e and keyboard
(36–87 ms per item), exports ZIP/totals/empty group/memory (peak RSS 332 MB for 100×500), scheduled email, cross-firm
export 404, invite-link and `@lid` rules, Ask-in-group 21st blocked, 6 banks' narrations, seeded recon buckets, manual
match audit, security headers, restore test (all table counts equal), k6 3000/3000 stored with p95 8 ms, retention
(objects 10 → 4, ledger rows kept), books/tally e2e 14/14. Partly verified (needs owner inputs): CI link, live QR and
live capture, 20k-row perf on the VPS, Excel visual check, fresh sign-up to first capture timing. Not done: eval on ≥ 200
real screenshots, Lighthouse on the deployed URL, Sentry event id.

---

## 11. Testing and evaluation

### 11.1 Unit and integration (Vitest)
- `pnpm test` runs unit tests and integration tests against **real** Postgres, Redis and S3 (the Docker services).
- Core: money, dates, UTR, validate (every rule code and every hold kind), text rules, proof merge, books/paid-via,
  tally report, matcher (card ±2 days, last-4), statement templates/generic/auto-reader/balance/password/line hash,
  statement extractor mock, document types and sorting rules, document entries (every flag, calculation and tax
  check variants, notes in minus, handwritten split, duplicates), payment records, cash book, trial balance/openings,
  doc readers (register layouts), pay mode, periods, Evolution parsers.
- DB: `rls.test.ts` (0 rows cross-firm, WITH CHECK, no BYPASSRLS, auto Cash account, append-only snapshots, CHECKs, new
  tables in the RLS loop).
- Worker: pipeline (webhook → ingest → extract → entry; duplicates; awaiting_key release), statements integration,
  books integration, reconcile scenario (expected vs actual buckets), exports build (re-reads the xlsx), retention,
  ops (backup/restore/health), report PDF, seed test (`seed-books.expected.json`, 24 scopes = 3 clients × all/each bank
  × Oct/Nov/Oct–Nov all equal).
- Books engine: posting invariants, numbering under concurrency, GST split, TB/P&L/BS, bill-wise, imports
  (new/unchanged/changed/skip), payroll engine, autoBooks idempotency and repost on edit.

### 11.2 End-to-end (Playwright, `pnpm --filter @ledgerlens/web test:e2e`)
Config `frontend/web/playwright.config.ts`, testDir `e2e`, base URL `E2E_BASE_URL` or it starts `pnpm dev` and waits on
`/api/health`; needs the worker. Specs: gate1-ui (ui-kit light/dark at 390/1440, shell at 360/768/1024/1440 with no
horizontal scroll, axe), gate4-review (approve/edit/reject/duplicate, keyboard-only 5 items, screenshots), gate4-perf
(20k-row day ledger: `data-testid="ledger-scroll"`/`row-count`, no long task > 50 ms, filter < 300 ms), gates-5-8
(cross-firm 404s, export download auth, schedule email via Mailpit, invalid API key → 400, key never returned, billing
routes 404, manual match audit, empty states), books-tally (Books 5, Statements 1, Tally 1, Reports/public 7 incl. PIN
lockout, proof scope, PDF, revoke), approval, admin-users. Screenshots go to `.artifacts/gates/`.

### 11.3 Extraction eval (`backend/eval`, `pnpm eval`)
- Golden set `backend/eval/golden/`: one `*.json` per file plus the image/PDF. **Images are gitignored** — real client
  data, kept in a private evaluation bucket and synced locally before a run. Collect with client consent; anonymise
  names/VPAs in stored copies if required.
```json
{ "image": "gpay_0001.jpg",
  "expected": { "is_payment_screenshot": true, "amount_paise": 320000, "utr": "330198765432",
                "txn_status": "success", "provider": "phonepe", "payee_vpa": "kumaryarns@okicici" },
  "tags": ["phonepe", "light", "cropped_bottom"], "message_ts": "2026-10-28T05:20:00Z" }
```
- Bills: golden files may point at a `.pdf` (sent as a `document` block) and set `expected.document_type`
  (payment_screenshot | bill | bank_statement | other; default derived from `is_payment_screenshot`). For bills
  `amount_paise` is the expected total (`null` when no single total should be picked), plus optional `bill_no`,
  `pay_mode`, `direction` (with a top-level `client_name`), `needs_review`, `flags`.
- `run.ts`: reads `EVAL_DIR` (default `golden`; empty → exit 2), `EXTRACTOR` (default mock here), models from env;
  normalises images like ingest; auto-approve via `decideReview` with `EVAL_THRESHOLD` (default 0.9); writes
  `reports/<iso>-<mode>.md` with payment field accuracy, document_type accuracy (overall and per class), a bills table
  (total exact match, fields, review decision), per-tag results, Sonnet-fallback rate and average cost per capture.
- **Fails (exit 1)** if: fewer files than `EVAL_MIN_IMAGES`; any wrong amount or UTR auto-approved; any bill auto-approved
  with a wrong total (or one expected to need review); amount exact-match < 99 %; UTR exact-match < 97 %; txn_status
  < 99 %. Gate run: `EXTRACTOR=anthropic ANTHROPIC_API_KEY=… EVAL_MIN_IMAGES=200 pnpm eval` on ≥ 200 real anonymised
  screenshots (GPay, PhonePe, Paytm, BHIM, ≥ 3 bank apps, failed/pending, cropped, dark mode). Re-run on every prompt or
  model change; CI fails on regression.
- `make-synthetic.ts` (run from `backend/eval`) writes `synthetic/`: syn_0001–0004 (payment, low-confidence UTR with a
  Sonnet override, pending, not-a-payment) and syn_b0* bills (printed, thermal, handwritten-style, PDF invoice,
  multi-total, own sales invoice, statement photo) using the mock PNG/PDF writers. It only tests the harness
  (`EVAL_DIR=backend/eval/synthetic pnpm eval`); its numbers are not evidence of accuracy.

### 11.4 End-to-end acceptance test — the Digital Vetri test pack
`test-data/Digital-Vetri-Complete-Test-Pack` is the product's acceptance test: a complete fictional bookkeeping year for
the client "Digital Vetri" (all identities, GSTINs, PANs, account numbers and CINs are fictional test values), test
period **01-10-2026 to 30-11-2026**, opening balances as on 30-09-2026.
- Folders `01`–`21`: `01_MASTER_DATA` (4 sheets: company, customers, suppliers + expense payees, ledgers with openings) and
  **129 client documents** in `02_SALES` (16), `03_PURCHASES` (12), `04_EXPENSES` (15), `05_BANK_STATEMENTS` (2 PDFs),
  `06_CASH_BOOK` (2), `07_LOANS_EMI` (4), `08_GST` (8: GSTR-1 CSVs, GSTR-2B xlsx, GSTR-3B PDFs, 2B working, filed
  screenshot), `09_TDS` (4), `10_TAX_CHALLANS` (4), `11_OPENING_BALANCES` (4), `12_CUSTOMER_OUTSTANDING` (3),
  `13_SUPPLIER_OUTSTANDING` (3), `14_PAYMENT_RECORDS` (9), `15_CUSTOMER_STATEMENTS` (4), `16_SUPPLIER_STATEMENTS` (4),
  `17_ADVANCES` (6), `18_FIXED_ASSETS` (5), `19_SALES_PURCHASE_ORDERS` (8), `20_EXCEPTION_TESTS` (11: new vendor
  invoice, loan statement without interest, unknown credit, handwritten tea-shop bill, duplicate bill number, clear bill
  with wrong total, cut invoice, GST mismatch invoice, wet bill, opening TB not tallying, blurred photo),
  `21_DUPLICATE_TESTS` (5: re-sent invoice, duplicate cash book, re-sent WhatsApp image, overlapping statement CSV,
  re-sent payment advice). Formats mix real-looking PDFs, phone photos (skewed, grayscale, several vendor layouts),
  screenshots, XLSX and CSV, with messy real-world file names.
- `00_README` (company profile, test instructions, document inventory) and `22_EXPECTED_RESULTS`:
  `Digital-Vetri-Expected-Results.xlsx` (40 sheets: masters + inventory; transactions by type; openings, outstandings,
  advances, fixed assets, depreciation; **expected vouchers, trial balance, P&L, balance sheet, cash book, bank
  reconciliation, GST reconciliation, TDS reconciliation, loan balances**; ageing and order status; **36 Intentional
  Exceptions, 37 Expected Review Docs, 38 Expected Recheck Docs, 39 Duplicate Test Cases, 40 Final Validation**) and
  `Digital-Vetri-Test-Execution-Guide.pdf`. The root also holds a ZIP of folders 02–21 for the "upload one ZIP" path.
- **Generator** `test-data/_generator` (`generate.ts`, `data.ts` company/parties/transactions, `accounting.ts` vouchers,
  TB, P&L, BS, outstandings, bank and cash lines, GST set-off, TDS register, depreciation, `docs.ts`, `render.ts` PDFs via
  pdfkit, images via @napi-rs/canvas + sharp, XLSX via exceljs, CSV): `tsx generate.ts` deletes and rebuilds the whole
  pack, the expected workbook and the ZIP (verified with `unzip -t`). Make its output path and module resolution
  relative to the repo (not an absolute home path).
- **Build the acceptance runner** (a committed script/test, not a scratch file): create a fresh firm and client "Digital
  Vetri" (GSTIN from the master), upload the ZIP (or every file in 02–21) as Client Documents, run the real pipeline
  (worker or inline), wait for quiescence, then compare against every sheet of the expected workbook: document types
  and purposes, Ledger entries, Review / Recheck / Correction lists (sheets 36–38), duplicates (39), vouchers, TB, P&L,
  BS, cash book, bank reconciliation, GST/TDS reconciliation, loan balances, ageing. Print a pass/fail table per sheet
  and the Final Validation sheet's checks. It must pass in mock mode (where the readers' mock payloads allow) and with a
  real key. **Fixes found by this run must be general rules — never special-case these files.**

### 11.5 Load and security checks
- k6 `docker/k6/webhook-burst.js`: 50 captures/s for 60 s → 0 lost, queue drains, p95 webhook < 300 ms.
- `curl -I` shows the security headers; restore test into a scratch DB with equal row counts; retention job deletes
  old images (before/after object counts); Sentry test event id via `/api/admin/sentry-test`.

---

## 12. Build phases and verification gates

Rules for every gate: paste the actual command output; `pnpm typecheck && pnpm lint && pnpm test` green; any failing
item = phase not done (fix, re-run, re-paste). Take an undo point (`refs/snapshots/…`) before each phase.

| Phase | Build | Gate evidence |
|---|---|---|
| 0 Foundation | Monorepo, tooling, Docker Compose (postgres, redis, evolution, rustfs, mailpit, adminer), env schema, CI | install/typecheck/lint/build output; `docker compose ps` healthy; missing env var → zod error (web and worker); green CI link |
| 1 Design system, auth, tenancy | `frontend/ui` tokens + components, `/ui-kit`, app shell (sidebar/rail/bottom tabs), theme toggle, Better Auth (email, magic link, Google, 2FA, admin), approval, firms/memberships/invites, RLS + `withFirm` | ui-kit screenshots light+dark at 390/1440; shell at 360/768/1024/1440 no h-scroll; cross-tenant 404 + 0 rows; axe 0 serious/critical |
| 2 WhatsApp ingestion | Evolution lifecycle, QR via SSE, webhook receiver (secret, idempotency, text/docs), group sync + mapping, ingest-media, uploads, health cron, risk copy | re-verified Evolution facts (§4.2); QR → connected → groups → mapped; image in group → capture row → stored object; replay → one capture; unmapped/fromMe ignored; wrong secret 401 |
| 3 Extraction | Extractors (Haiku → Sonnet, tool schemas, caching, mocks), parsers, validator, dedup, awaiting_key, usage counters, text rules, proof merge, eval harness | parser/validator tests; eval report (real gate thresholds); duplicate → duplicate; no key → awaiting_key → released |
| 4 Core screens | Dashboard (SSE feed), Review (split view, shortcuts, swipe, holds), Ledger (day view, virtualised), `/t/[id]`, Clients (table), Bookkeeping single-entry | review e2e; keyboard-only 5 items; screenshots 390/1440 light/dark; 20k-row perf |
| 5 Statements & Tally | Statement intake (CSV/XLSX mapping + auto-read, PDF templates, passwords, AI scans), account linking, openings, line hash, auto-ignore, 3-pass matcher, Tally screen, statement entries, Ask for proof | narration fixtures ≥ 4 banks; seeded bucket counts expected = actual; manual match/unmatch audited; statements integration suite |
| 6 Client Documents | Sorting (blur, readability, AI + keywords, mirroring, column confirm), every purpose route (§4.4), holds | unit tests per purpose; Digital Vetri document-type and hold lists match sheets 36–39 |
| 7 Books engine | Masters, vouchers, posting engine, GST, bill-wise, banking, reports, inventory, payroll (incl. 0022 wiring), import/export, Data entry screens | posting invariants; TB/P&L/BS balance; GSTR-1/3B outputs; payroll rules |
| 8 autoBooks & openings | Ledger → vouchers, suspense, challans, loans, payment settlements, automatic openings, bank openings | idempotent re-sync; Digital Vetri expected vouchers, TB, P&L, BS, recon sheets match |
| 9 Reports & exports | Share links, public page, PDF, Post/Send PDF, exports per group/ZIP/schedules, Excel links, Ask in group | Gate items of §4.10–4.12 ACs (sanitized names, totals, empty group, 100×500 < 512 MB, schedule email, cross-firm 404, links, `@lid`, 21st reply blocked) |
| 10 Marketing & onboarding | Landing, pricing (licence), security, FAQ, legal placeholders, onboarding wizard, empty states, emails | Lighthouse mobile targets on the deployed URL; sign-up → first capture < 5 min; every empty state screenshot |
| 11 Hardening & launch | Admin console, Database health + db-ops, Sentry, pino logs, headers, rate limits, retention, k6, Coolify deploy, Digital Vetri acceptance | headers; restore test counts; k6 summary; retention before/after; Sentry event id; acceptance runner all green; launch checklist (§10.8) updated |

---

## 13. Decisions and constraints (from the ADRs — do not reverse without the owner)

**ADR 0001 — stack deviations from the original spec**
| Area | Original | Decision | Why |
|---|---|---|---|
| Local object storage | MinIO | RustFS 1.0.4 (S3-compatible) | MinIO images no longer published; code is plain S3 API |
| RLS | policies + app role without BYPASSRLS | same, **not FORCEd** | FORCE breaks SECURITY DEFINER lookups; owner role only for migrations and narrow definer functions |
| UTR unique index | excludes duplicate | also excludes rejected | a rejected/failed payment must not block the real one |
| Per-firm fairness | BullMQ group key | Redis in-flight cap per firm + re-delay | BullMQ groups are a Pro feature |
| Forced tool use | forced JSON schema | `tool_choice: auto` + strict tool + "no tool call = permanent error" + zod | current models reject forced tool_choice with extended options |
| Near-duplicate images | pHash ≤ 4 → review | pHash ≤ 4 **and** no UTR **and** same amount **and** same minute | ADR 0003 |
| Contrast tokens | spec values | darker text-3/warn | WCAG 2.2 AA 4.5:1 everywhere |
| Review auto-focus | auto-focus flagged field | highlight; **E** focuses | auto-focus swallowed single-key shortcuts |
| Billing | Razorpay subscriptions + quotas | one-time licence, BYOK | ADR 0004 |
| Policy env | NODE_ENV=production | `APP_ENV=production` | `next build/start` always sets NODE_ENV=production |
| Media download | by message id | store Evolution `{key, message}` on the capture | ADR 0002 |
| Theme bootstrap | — | server reads `ll_theme` cookie, sets `data-theme` | no inline script; CSP stays nonce-only |
| Dashboard path | `/` | `/dashboard` (`/` is the landing page) | |

**ADR 0002 — Evolution API pinned at v2.3.7** (Baileys 7.0.0-rc.9): endpoints, payloads and differences as in §4.2
(lowercase dotted events, nested webhook body, raw message needed for media and quoted replies, admin check via
participants, mandatory `getParticipants`, envelope apikey never used for auth, `base64:false` to keep webhooks small).
Re-verify on every image change: run `pnpm exec vitest run backend/core/src/evolution.test.ts` and repeat the probe
(create → connect → webhook set/find → capture one `qrcode.updated` → logout → delete). Not yet live-verified (needs a
paired phone): `messages.upsert`, `connection.update` open, groups/participants/inviteCode on a real session, media
download, quoted reply, reaction.

**ADR 0003 — near-duplicate screenshots:** exact sha256 → duplicate (no model call, not charged); pHash ≤ 4 only with
no UTR + equal amount + same minute → DUP_IMAGE_SIMILAR (Review). Review volume on demo data fell from 61/64 to the
expected exception rate; re-encoded forwards with a readable UTR are caught by DUP_UTR.

**ADR 0004 — one-time licence with bring-your-own keys** (supersedes billing): no subscriptions, plans, quotas or
Razorpay; no `plans`, `subscriptions`, `webhook_events` tables, no `/billing` routes, no `BILLING_PROVIDER`/`RAZORPAY_*`
or platform `ANTHROPIC_API_KEY`. Keys per firm (Anthropic required; Resend + From optional), verified, encrypted, hint
only. No key or suspended → `awaiting_key`, daily reminder, released on save. Usage shown as approximate spend. No plan
limits on clients/members/numbers; every feature included. Platform admins suspend/reactivate licences (audited).

**ADR 0005 — two levels of administration:** platform admins (`user.role='admin'`, `/admin`, bootstrap via
`SUPERADMIN_EMAILS`) manage every user and firm; firm owners/admins manage only their members. Non-admins get 404.
Guards: last active owner kept; admins can't ban/demote/delete themselves; firm deletion needs the exact name;
cross-firm reads via narrow definer functions; per-firm writes under `withFirm`.

**ADR 0006 — Books & Tally:** (1) single-entry receipts & payments Bookkeeping uses `transactions` as entries (no
categories/double entry/GST there — that lives in the Books engine); (2) bank accounts per client + automatic Cash
account, `account_source` auto | bank_match | manual, a person's choice never overwritten; (3) one payment = one
entry, extra proofs in `entry_proofs`, merge pure + audited + reversible; (4) AI only in the extractors (PDFs as
`document` blocks); (5) BYOK unchanged; (6) statements: saved mapping / pdfjs templates + generic / AI for scans,
running-balance validated, encrypted PDF passwords, `line_hash` dedupe (statements without a balance column dedupe less
strictly); (7) Tally = 3-pass matcher generalised to `{client, from, to, accountIds}`, card ±2 days + last-4, cash
excluded, pure `buildTallyReport`, debounced re-tally; (8) client sharing by token links (sha256 stored, PIN, expiry,
revoke, live or snapshot), PDF via pdfkit + Noto Sans, no headless browser — anyone holding a token can read that report
(mitigated by PIN, expiry, revoke, scope checks); CSP `frame-ancestors 'self'`; (9) WhatsApp out is always a human
click, shared 20/group/day, audited; (10) database self-care (backup, restore test, data check, `ops_runs`, admin emails).

**Product decisions by the owner (binding):**
- Sure readings go straight to the Ledger (and Books); **only flagged items wait**; Review only for handwritten bills,
  suspected edits and possible duplicates; Recheck for unreadable values; Correction for figures that don't hold together.
- Every handwritten bill goes to Review.
- Every statement upload sets the bank opening (earliest statement decides).
- Books = a 1:1 AuditOS copy plus only the listed extras; Data entry companies stay separate from Books companies.
- Clients page is a table; Data entry company list is simple one-row cards; avoid clutter (chips, gradient strips).
- Theme "Ledger & Brass" via tokens; no hard-coded purple; don't change UI that the owner did not ask to change.
- The firm brings its own Anthropic key. The AI only copies printed values; all checks are code.
- Fixes are general rules for any client's layouts, never tuned to test files. Synthetic identities only.
- Undo points are git refs `refs/snapshots/*`.

---

## 14. Known gaps to close (present in code or docs, not finished)
- Payroll automation (migration 0022): tables + pure engine exist; service, routes and UI still run the older flow —
  wire imports, review → approval → post, salary/statutory payments; ensure employer contributions credit their payable
  ledger so runs with employer PF/ESI balance; include `de_payroll_payments`/`de_payroll_imports` in the RLS table list.
- Recheck and Correction have no dedicated pages; items show on their document stage and as Ledger labels.
- Debtors/creditors openings set party totals only, not bill-wise.
- Sales/Purchase Order conversion, fixed-asset depreciation/disposal postings: documents are filed as reference today;
  the expected workbook has depreciation and order-status sheets — implement only if the acceptance run requires it.
- Inventory valuation setting offers FIFO but code computes average.
- `/settings/security` has no session list / revoke UI (sessions rotate daily).
- No spend cap or alert on a firm's Anthropic account (firms set limits in the Anthropic console).
- `transactions.category` has no general-purpose UI beyond the automated categories.
- WhatsApp document capture of every format is built, but live WhatsApp behaviour needs a paired phone to verify.
- Bounding-box overlay on Review (hover a field → highlight on the image) is a later phase.
- Exports beyond Excel/CSV (Google Sheets live sync, Zoho Books) are out of scope; Tally XML is export-only from Books.
- The Digital Vetri acceptance runner (§11.4) must be committed and green.

*End of master prompt.*
