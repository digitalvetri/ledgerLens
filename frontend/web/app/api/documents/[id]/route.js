// The handlers live in backend/app-modules; Next.js needs this file to serve the URL.
// Plain .js on purpose: Data entry is type-checked by its own tsconfig (backend/app-modules/data-entry/tsconfig.json) in `pnpm typecheck`.
export { PATCH } from '@ledgerlens/modules/clients/server/routes/api/documents/[id]/route';
export { DELETE } from '@ledgerlens/modules/data-entry/server/routes/api/documents/[id]/route';
