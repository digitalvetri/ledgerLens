// The handler lives in backend/app-modules/admin/server/routes/admin/queues/[[...path]]/route.ts; Next.js needs this file to serve the URL.
export { GET, POST, PUT, PATCH, DELETE } from '@ledgerlens/modules/admin/server/routes/admin/queues/[[...path]]/route';
export const dynamic = 'force-dynamic';
