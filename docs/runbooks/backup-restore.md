# Runbook — backups and restore

- Nightly (cron on the VPS, 02:30 IST): `docker compose run --rm migrate pnpm --filter @ledgerlens/db backup` → encrypted (AES-256-GCM, `BACKUP_ENCRYPTION_KEY`) `pg_dump` in `${S3_BUCKET}-backups/db/`, 30-day retention.
- Weekly restore test: `pnpm --filter @ledgerlens/db restore-test` (needs `RESTORE_SUPERUSER_URL` to create a scratch DB). Prints production vs restored row counts; exits non-zero on failure.
- Real restore: stop web/worker, download + decrypt the chosen backup (same code as restore-test), `pg_restore --clean` into `ledgerlens`, run `pnpm db:migrate` (re-applies RLS + functions), start services.
- Keep `BACKUP_ENCRYPTION_KEY` in a password manager outside the server; without it backups are unreadable.
