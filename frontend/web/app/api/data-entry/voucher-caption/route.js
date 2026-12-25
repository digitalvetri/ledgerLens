// The handler lives in backend/app-modules/data-entry/server/routes/api/data-entry/voucher-caption/route.ts; Next.js needs this file to serve the URL.
// Plain .js on purpose: Data entry is type-checked by its own tsconfig (backend/app-modules/data-entry/tsconfig.json) in `pnpm typecheck`.
export { POST } from '@ledgerlens/modules/data-entry/server/routes/api/data-entry/voucher-caption/route';
