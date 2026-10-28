# LedgerLens — launch checklist

Status of every Verification Gate (§16) as of 2026-10-28, on a local stack (Docker: Postgres 16, Redis 7, Evolution
API v2.3.7, RustFS S3, Mailpit). Raw outputs are in `.artifacts/gates/` (regenerate: commands below).

Legend: ✅ verified locally with raw evidence · 🟡 built and partly verified, the rest needs something only you can provide · ⛔ not done

## What only you can provide
1. **A dedicated SIM/phone** to scan the WhatsApp QR. This is needed for Gates 2.2, 2.3 live, 5.10 phone, 8.2 and the live parts of ADR 0002.
2. **About 200 real, anonymized UPI screenshots** with expected values (Appendix C), plus an Anthropic key. This is needed for Gate 3.2.
3. **An Anthropic API key of your own** to try a firm end to end in `EXTRACTOR=anthropic` mode (customers add theirs in Settings → API keys).
4. **A platform Resend key and domain** (sign-in emails), Google OAuth client, and a Sentry DSN.
5. **A GitHub repository** for the green CI link (Gate 0.4). The workflow is in `.github/workflows/ci.yml`.
6. **Excel desktop and mobile, and Google Sheets**, to manually open an exported file (Gate 5.8 screenshots).
7. **A VPS in an India region and a domain** (`APP_DOMAIN`). Then run `--profile app`, and do the Lighthouse run (Gate 8.1) on the deployed URL.
8. **A lawyer's review** of the Terms, Privacy Policy and DPA (§15). The pages in the app are placeholders.
9. **Your licence wording/price** in `packages/config/src/brand.ts` (billing was replaced by a one-time licence — ADR 0004).

## Gate status

| Gate | Item | Status | Evidence / note |
|---|---|---|---|
| 0.1 | install, typecheck, lint, build | ✅ | `.artifacts/gates/static.txt`; `pnpm build` green |
| 0.2 | `docker compose ps` healthy | ✅ | `gate0-compose.txt` (all infra healthy; RustFS healthcheck added). Production `web`/`worker` images **build**; the full `--profile app` stack was not started locally (needs a container `.env` with service hostnames) |
| 0.3 | Missing env var → zod error | ✅ | `gate0-failfast.txt` (web and worker) |
| 0.4 | Green CI run | 🟡 | Workflow written; needs a GitHub repo |
| 1.1 | `/ui-kit` light+dark at 390/1440 | ✅ | `gate1-ui-kit-*.png` |
| 1.2 | Shell at 360/768/1024/1440, no h-scroll | ✅ | Playwright output plus `gate1-shell-*.png` |
| 1.3 | Cross-tenant: 404 and 0 rows | ✅ | `rls.test.ts` (0 rows, WITH CHECK, no BYPASSRLS); firm B → A's `/clients/{id}`, `/t/{id}`, `/r/{id}`, API → all 404 (`gates-5-8.spec.ts`) |
| 1.4 | axe 0 serious/critical | ✅ | `axe: 0 violations` |
| 2.1 | ADR 0002 with pinned version | ✅ | `docs/adr/0002-evolution-api.md`. Create/connect/QR/webhook were verified live; the rest is verified from source |
| 2.2 | QR → connected → groups → mapped | 🟡 | UI and API built; QR shown live from Evolution. **Needs a phone scan** |
| 2.3 | Image in group → capture row → stored object | 🟡 | Verified with a simulated webhook plus the real ingest/storage path (`pipeline.test.ts`). A live WhatsApp message needs the phone |
| 2.4 | Replay → one capture | ✅ | `route.test.ts` (evolution webhook) |
| 2.5 | Unmapped group / text ignored | ✅ | same |
| 2.6 | Wrong secret → 401 | ✅ | same |
| 3.1 | Parser and validator unit tests | ✅ | `parseInrToPaise` 33 cases, `parseUpiDate` 21 formats, every rule code |
| 3.2 | Accuracy on ≥200 real screenshots | ⛔ | Harness is ready (`pnpm eval`). **Not run: no golden set and no API key.** The synthetic self-test is not evidence |
| 3.3 | Duplicate screenshot → duplicate | ✅ | `pipeline.test.ts` (sha256, and UTR) |
| 3.4 | Held capture → released (now: no AI key → `awaiting_key` → released when a key is saved) | ✅ | `pipeline.test.ts` |
| 4.1 | Approve / edit (edits row) / reject / duplicate | ✅ | `gate4-review.spec.ts` |
| 4.2 | Keyboard-only review of 5 items | ✅ | same (36–87 ms per item) |
| 4.3 | Review and Ledger at 390/1440 light/dark | ✅ | `gate4-*.png` |
| 4.4 | 20k rows: no long task >50 ms; filter <300 ms | 🟡 | Production build, run alone: 0 long tasks in 3/3 runs; filter 30–69 ms server, 158–256 ms end to end. In the full suite on this shared dev machine one 73 ms long task appeared once — re-measure on the VPS |
| 5.1 | ZIP with 3 sanitized names and `_index.xlsx` | ✅ | `apps/worker/src/exports/build.test.ts` (`unzip -l` in the test output) |
| 5.2 | File rows and totals = app numbers | ✅ | same, which re-reads the xlsx files |
| 5.3 | Empty group skipped and listed | ✅ | same |
| 5.4 | Screenshot of an opened file | 🟡 | The test checks UTR is a 12-digit text cell. A visual screenshot in Excel is manual |
| 5.5 | 100 groups × 500 rows < 512 MB RSS | ✅ | `exports/bench.ts`: peak RSS **332 MB** |
| 5.6 | Schedule "now" → email received | ✅ | `gate5-schedule-email.txt`: Mailpit received "ledgers … are ready" with a sign-in-protected `/api/exports/{id}/download` link. Production email needs Resend. (This check found and fixed a worker JSX-runtime crash) |
| 5.7 | Another firm cannot download an export | ✅ | `gates-5-8.spec.ts` (owner 302, other firm 404, logged-out → sign-in) |
| 5.8 | Links in Excel, Excel mobile and Sheets | 🟡 | Automated: logged-out → sign-in, other firm → 404, fresh signed URL on every visit. The link carries no expiry, so it still works 30 days later by construction. Opening the file in Excel desktop/mobile/Sheets is manual |
| 5.9 | Group invite link only when admin and setting is ON; `@lid` → name only | ✅ | `exports/build.test.ts`, and the webhook `@lid` test |
| 5.10 | Ask-in-group quoted reply; 21st blocked | 🟡 | The 21st reply is blocked (429) and the audit row is written on send. **The quoted reply showing in WhatsApp needs the phone** |
| 6.1 | Narration fixtures for ≥4 banks | ✅ | `utr.test.ts`, `statement.test.ts` (HDFC, SBI, ICICI, Axis, Kotak, BoB) |
| 6.2 | Seeded scenario, expected vs actual | ✅ | `apps/worker/src/reconcile.test.ts` (4 / 2 / 3 / 5) |
| 6.3 | Manual match/unmatch → audit_log | ✅ | `gates-5-8.spec.ts` |
| 7 | Billing & plans | — | **Replaced** by a one-time licence + bring-your-own API keys (ADR 0004). Verified instead: invalid key → 400; key stored encrypted, never returned (hint only); held screenshots released on save (`gates-5-8.spec.ts`, `pipeline.test.ts`); billing routes return 404 |
| 8.1 | Lighthouse mobile scores | ⛔ | Run on the deployed HTTPS URL (local dev is not representative) |
| 8.2 | Fresh sign-up → first capture < 5 min | 🟡 | Sign-up through onboarding takes 0.8–1.6 s in e2e. The scan and first capture need the phone |
| 8.3 | Every empty state | ✅ | `gate8-empty-*.png` |
| 9.1 | `curl -I` security headers | ✅ | `gate9-headers.txt` (CSP with nonce, HSTS, XFO DENY, nosniff, Referrer-Policy) |
| 9.2 | Restore from backup into a scratch DB | ✅ | `backup.ts` + `restore-test.ts`: all 10 table counts equal |
| 9.3 | 50/s for 60 s, 0 lost, p95 < 300 ms | ✅ | `.artifacts/k6-summary.txt`: 3000/3000 stored, **p95 8 ms**. Media download in that run fails by design (no paired phone) |
| 9.4 | Retention deletes old images | ✅ | `retention.test.ts`: objects 10 → 4, ledger rows kept |
| 9.5 | Sentry test event id | ⛔ | `/api/admin/sentry-test` exists; needs `SENTRY_DSN` |

## Not yet built / known gaps
- PDF bank statements and WhatsApp `documentMessage` images are phase 3 (out of scope by spec).
- The pHash bounding-box overlay on Review is phase 2 (out of scope by spec).
- The `transactions.category` column exists but has no UI.
- Firms see their AI spend on the dashboard; there is no spend cap or alert on their Anthropic account (set limits in the Anthropic console).
- `/settings/security` has no session-list or revoke UI yet (sessions do rotate daily).

## Before go-live
- [ ] `APP_ENV=production`, platform Resend key, `EVOLUTION_WEBHOOK_BASE_URL` = public HTTPS URL, Evolution `AUTHENTICATION_EXPOSE_IN_FETCH_INSTANCES=false`
- [ ] R2 bucket (private) in an India-region account; `S3_PUBLIC_ORIGIN` added to CSP `img-src`
- [ ] Host cron jobs: nightly `backup`, weekly `restore-test`
- [ ] Uptime check on `/api/health`; Sentry DSN; log shipping (pino JSON → Better Stack/Loki)
- [ ] Gate 3.2 run on the real golden set **passes**; keep it in CI with secrets
