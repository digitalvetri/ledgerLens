# ADR 0001 — Stack decisions and deviations from the spec

| Area | Spec | Built | Why |
|---|---|---|---|
| Object storage (local) | MinIO | **RustFS** 1.0.4 (S3-compatible) | MinIO images are no longer published on Docker Hub/quay. Production uses R2 per spec; code is plain S3 API. |
| RLS | policies + app role without BYPASSRLS | Same, **not FORCEd** | FORCE RLS makes `SECURITY DEFINER` lookups error. The owner role is used only by migrations and the narrow definer functions in `sql/rls.sql` (webhook → firm, invite, sign-up, cron fan-out, admin). The app role is filtered on every tenant table (tested in `packages/db/src/rls.test.ts`). |
| UTR unique index | `where utr is not null and review_state <> 'duplicate'` | also excludes `rejected` | A rejected (e.g. failed) payment must not block the real one. |
| Per-firm fairness | BullMQ group key | Redis in-flight cap per firm (4) + re-delay | BullMQ groups are a Pro feature. |
| Forced tool use | forced JSON schema | `tool_choice: auto` + strict tool + "no tool call = permanent error" | Current Claude models reject forced `tool_choice` with extended options; result is still schema-validated with zod. |
| Near-duplicate images | pHash ≤ 4 → review | pHash ≤ 4 **and** no UTR **and** same amount + same minute | See ADR 0003 — receipts share templates; plain pHash flagged 75% of demo data. |
| `--text-3`, `--warn` (light) | #7D8189, #9A6A12 | #64686F, #8A5E0F | WCAG 2.2 AA 4.5:1 on all paper/tint surfaces (axe 0 violations). Dark tokens unchanged. |
| Review auto-focus | flagged field auto-focus | flagged field highlighted; **E** focuses it | Auto-focus swallowed the single-key shortcuts (J/K/A/R/D). E → type → Enter approves. |
| Billing (§12) | Razorpay subscriptions + quotas | one-time licence, firms bring their own AI/email keys | Owner decision — ADR 0004. |
| Policy env | NODE_ENV=production | `APP_ENV=production` | `next build/start` always sets NODE_ENV=production. |
| Media download | by message id | stores Evolution `{key, message}` on the capture | ADR 0002 — Evolution needs the raw message when message persistence is off. |
| Theme bootstrap | — | server reads `ll_theme` cookie and sets `data-theme` | No inline script needed; CSP stays nonce-only for scripts. |
| Dashboard path | `/` | `/dashboard` (`/` is the landing page) | §14.1 and §14.5 both claim `/`; Gate 8 names `/dashboard`. |
