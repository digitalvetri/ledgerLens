# syntax=docker/dockerfile:1.7
# Node 24 LTS (spec: Node 20 is deprecated; native modules sharp/argon2 are built for this ABI).
FROM node:24-bookworm-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=1
RUN corepack enable && apt-get update && apt-get install -y --no-install-recommends postgresql-client ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app

FROM base AS deps
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
COPY packages/config/package.json packages/config/
COPY packages/core/package.json packages/core/
COPY packages/db/package.json packages/db/
COPY packages/server/package.json packages/server/
COPY packages/ui/package.json packages/ui/
COPY eval/package.json eval/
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
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0
COPY --from=build /app/apps/web/.next/standalone ./
COPY --from=build /app/apps/web/.next/static ./apps/web/.next/static
USER node
EXPOSE 3000
CMD ["node", "apps/web/server.js"]

FROM deps AS worker
ENV NODE_ENV=production LL_SERVICE=worker
COPY . .
WORKDIR /app/apps/worker
USER node
CMD ["./node_modules/.bin/tsx", "src/main.ts"]

# One-shot: drizzle migrations + RLS policies/functions + bucket creation. Runs before web/worker start.
FROM deps AS migrate
COPY . .
WORKDIR /app/packages/db
CMD ["./node_modules/.bin/tsx", "scripts/migrate.ts"]

# Postgres 16 with the role split (ll_owner / ll_app, §15) baked in as an init script.
FROM postgres:16-alpine AS postgres
COPY infra/postgres/00-roles.sh /docker-entrypoint-initdb.d/00-roles.sh
