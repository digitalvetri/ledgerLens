// The handler lives in backend/app-modules/tools/server/routes/api/tools/[[...path]]/route.ts (it serves /api/tools,
// /api/tool-jobs and /api/tool-documents); Next.js needs this file to serve the URL.
// Plain .js on purpose: Tools is type-checked by its own tsconfig (backend/app-modules/tools/tsconfig.json) in `pnpm typecheck`.
export { DELETE, GET, POST } from '@ledgerlens/modules/tools/server/routes/api/tools/[[...path]]/route';
export const runtime = 'nodejs';
export const maxDuration = 300;
