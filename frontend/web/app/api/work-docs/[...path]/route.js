// The handler lives in backend/app-modules/work-docs/server/routes/api/work-docs/[...path]/route.ts; Next.js needs this file to serve the URL.
// Plain .js on purpose: Document formats is type-checked by its own tsconfig (backend/app-modules/work-docs/tsconfig.json) in `pnpm typecheck`.
export { DELETE, GET, PATCH, POST, PUT } from '@ledgerlens/modules/work-docs/server/routes/api/work-docs/[...path]/route';
