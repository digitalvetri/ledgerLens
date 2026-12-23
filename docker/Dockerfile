# syntax=docker/dockerfile:1.7
# Node 24 LTS (spec: Node 20 is deprecated; native modules sharp/argon2 are built for this ABI).
FROM node:24-bookworm-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=1
# PostgreSQL 16 client tools from the PostgreSQL apt repo: pg_dump/pg_restore must be at least the server version (16) —
# Debian bookworm only ships 15, which refuses to dump a 16 server (nightly backup + weekly restore test run in the worker).
RUN corepack enable && apt-get update && apt-get install -y --no-install-recommends ca-certificates curl gnupg && \
    install -d /usr/share/postgresql-common/pgdg && \
    curl -fsSL -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc https://www.postgresql.org/media/keys/ACCC4CF8.asc && \
    echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt bookworm-pgdg main" > /etc/apt/sources.list.d/pgdg.list && \
    apt-get update && apt-get install -y --no-install-recommends postgresql-client-16 && \
    apt-get purge -y gnupg && apt-get autoremove -y && rm -rf /var/lib/apt/lists/*
WORKDIR /app

FROM base AS deps
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY frontend/web/package.json frontend/web/
COPY backend/app-modules/package.json backend/app-modules/
COPY backend/worker/package.json backend/worker/
COPY backend/config/package.json backend/config/
COPY backend/core/package.json backend/core/
COPY backend/db/package.json backend/db/
COPY backend/server/package.json backend/server/
COPY frontend/ui/package.json frontend/ui/
COPY backend/eval/package.json backend/eval/
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile

FROM deps AS build
COPY . .
# Build-time env: only shape-valid placeholders; real values are injected at runtime (fail-fast at boot).
RUN cp .env.example .env.build && sed -i 's/ *#.*$//' .env.build && \
    set -a && . ./.env.build && set +a && export NODE_ENV=production APP_ENV=development && \
    ENCRYPTION_KEY=$(head -c32 /dev/zero | base64) BETTER_AUTH_SECRET=build-placeholder-build-placeholder-0000 \
    EVOLUTION_GLOBAL_API_KEY=placeholder EXTRACTOR=mock EMAIL_PROVIDER=log \
    pnpm --filter @ledgerlens/web build && rm .env.build

FROM base AS web
# The commit this image was built from: /api/health reports it, so a deploy can check the new version is the one running.
ARG APP_VERSION=dev
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0 APP_VERSION=$APP_VERSION
# Tools & Converters run in the web process: LibreOffice (Word/Excel → PDF), Ghostscript (compress), qpdf (unlock),
# poppler (OCR of PDFs) and the fonts the converted documents use.
RUN apt-get update && apt-get install -y --no-install-recommends \
      libreoffice-writer-nogui libreoffice-calc-nogui ghostscript qpdf poppler-utils fonts-crosextra-carlito fonts-liberation && \
    rm -rf /var/lib/apt/lists/* && soffice --version && gs --version && qpdf --version && pdftoppm -v
COPY --from=build /app/frontend/web/.next/standalone ./
COPY --from=build /app/frontend/web/.next/static ./frontend/web/.next/static
USER node
EXPOSE 3000
CMD ["node", "frontend/web/server.js"]

FROM deps AS worker
ARG APP_VERSION=dev
ENV NODE_ENV=production LL_SERVICE=worker APP_VERSION=$APP_VERSION
# qpdf: opens clients' locked PDFs with the password they gave.
RUN apt-get update && apt-get install -y --no-install-recommends qpdf && rm -rf /var/lib/apt/lists/* && qpdf --version
COPY . .
# Report PDFs embed these fonts (report-pdf/build.ts resolves them relative to the source file or cwd `assets/fonts`).
# Fail the build early if they are missing instead of producing PDFs with broken text at runtime.
RUN test -s backend/worker/assets/fonts/NotoSans-Regular.ttf && test -s backend/worker/assets/fonts/NotoSans-Bold.ttf && \
    test -f backend/worker/node_modules/pdfkit/package.json && test -f backend/core/node_modules/pdfjs-dist/package.json && \
    pg_dump --version
WORKDIR /app/backend/worker
USER node
CMD ["./node_modules/.bin/tsx", "src/main.ts"]

# One-shot: drizzle migrations + RLS policies/functions + bucket creation. Runs before web/worker start.
FROM deps AS migrate
COPY . .
WORKDIR /app/backend/db
CMD ["./node_modules/.bin/tsx", "scripts/migrate.ts"]

# Postgres 16 with the role split (ll_owner / ll_app, §15) baked in as an init script.
FROM postgres:16-alpine AS postgres
COPY docker/postgres/00-roles.sh /docker-entrypoint-initdb.d/00-roles.sh
