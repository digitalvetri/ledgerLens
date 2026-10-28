# LedgerLens

WhatsApp UPI-screenshot capture → verified, de-duplicated, bank-reconciled ledger → Excel. For auditors and CA firms.
Spec: [`docs/ledgerlens-spec.md`](docs/ledgerlens-spec.md). Launch status per gate: [`docs/LAUNCH_CHECKLIST.md`](docs/LAUNCH_CHECKLIST.md).

## Layout
```
apps/web        Next.js 16 (App Router) — UI, auth (Better Auth), route handlers, Evolution webhook, SSE
apps/worker     BullMQ processors — ingest-media, extract, reconcile, export, group-sync, wa-health, usage, retention, schedules
packages/db     Drizzle schema + migrations, RLS policies (sql/rls.sql), withFirm(), definer functions, backup/restore scripts
packages/core   Pure logic — money/date/UTR parsers, validation, extractor (Claude + mock), recon matcher, statements, Evolution client
packages/server Shared server code — storage (S3/R2), queues, Redis pub/sub, email templates, audit, group sync, export queries
packages/ui     Sovereign tokens + components
packages/config env schema (zod, fail-fast), brand.ts (name + licence label)
eval/           Extraction accuracy harness (Gate 3)
infra/          docker-compose (postgres, redis, evolution, s3, mailpit; web/worker/caddy under --profile app), Caddyfile, Dockerfile, k6
```

## Run locally
```bash
cp .env.example .env            # then fill ENCRYPTION_KEY, BETTER_AUTH_SECRET, EVOLUTION_GLOBAL_API_KEY
pnpm install
pnpm infra:up                   # postgres :54329, redis :63799, evolution :8080, s3 :9000, mailpit :18025
pnpm db:migrate                 # migrations + RLS + plans + buckets
pnpm --filter @ledgerlens/worker seed:demo   # optional: demo firm (login in apps/worker/scripts/seed-demo.ts)
pnpm dev                        # web :3000 + worker
```
**Commercial model:** one-time licence, no subscriptions. Each firm adds its **own Anthropic API key** (and optionally a Resend
key + sender) in Settings → API keys; keys are verified with the provider, stored AES-256-GCM encrypted, and only a 4-character
hint is ever shown. Screenshots that arrive before a key exists are stored as `awaiting_key` and read automatically once one is saved.
The licence label lives in `packages/config/src/brand.ts`; the super-admin console can suspend/reactivate a firm.

Provider switches (all in `.env`): `EXTRACTOR=anthropic|mock`, `EMAIL_PROVIDER=resend|smtp|log`.
Mock providers are refused when `APP_ENV=production`. The mock extractor reads a JSON payload embedded in the PNG
(`writeMockPng`), so tests and the demo seed exercise the full pipeline deterministically.

## Admin
`/admin` (platform admins only) manages every user and firm: create users, roles, bans, passwords, sessions, memberships,
firms, licences, audit log — see [docs/adr/0005-platform-admin.md](docs/adr/0005-platform-admin.md). Emails listed in
`SUPERADMIN_EMAILS` become platform admins automatically when they sign in.

## Checks
```bash
pnpm typecheck && pnpm lint && pnpm test      # unit + integration (real Postgres/Redis/S3)
pnpm --filter @ledgerlens/web test:e2e         # Playwright gates (needs web on :3000 and the worker)
pnpm eval                                      # extraction accuracy on eval/golden (see eval/README.md)
```

## Deploy on Coolify (live: https://ledger.dv-crm.online)
Application → Docker Compose build pack, file `/docker-compose.coolify.yml`, domain on the `web` service.
Required environment variables: `APP_URL`, `POSTGRES_PASSWORD`, `LL_OWNER_PASSWORD`, `LL_APP_PASSWORD`, `ENCRYPTION_KEY`
(32-byte base64), `BETTER_AUTH_SECRET`, `EVOLUTION_GLOBAL_API_KEY`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `EMAIL_FROM`,
`SUPERADMIN_EMAILS`; for real email add `EMAIL_PROVIDER=resend` + `RESEND_API_KEY`. Migrations run automatically
(`migrate` service) before `web`/`worker` start. Never change `ENCRYPTION_KEY` after first use (stored keys become unreadable).

## Production
`docker compose -f infra/docker-compose.yml --env-file .env --profile app up -d` builds web + worker + Caddy (TLS).
Set `APP_ENV=production`, a platform Resend key (for sign-in emails), `APP_DOMAIN`, and run `pnpm db:migrate` (or the `migrate`
Docker target) on deploy. Nightly backup: `pnpm --filter @ledgerlens/db backup`; weekly: `pnpm --filter @ledgerlens/db restore-test`.
