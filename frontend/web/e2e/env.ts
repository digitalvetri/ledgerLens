import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
export const ART = `${ROOT}.artifacts/gates`;
process.loadEnvFile(`${ROOT}.env`);

/** Test-only accounts created by global-setup (localhost only). */
export const USERS = {
  a: { email: 'e2e-a@ledgerlens.test', password: 'e2e-password-a-2026', state: `${ROOT}.artifacts/state-a.json` },
  b: { email: 'e2e-b@ledgerlens.test', password: 'e2e-password-b-2026', state: `${ROOT}.artifacts/state-b.json` },
  bulk: { email: 'e2e-bulk@ledgerlens.test', password: 'e2e-password-bulk-2026', state: `${ROOT}.artifacts/state-bulk.json` },
  admin: { email: 'e2e-admin@ledgerlens.test', password: 'e2e-password-admin-2026', state: `${ROOT}.artifacts/state-admin.json` },
  /** Books & Tally sample data (seed:books). */
  books: { email: 'e2e-books@ledgerlens.test', password: 'e2e-password-books-2026', state: `${ROOT}.artifacts/state-books.json` },
} as const;
