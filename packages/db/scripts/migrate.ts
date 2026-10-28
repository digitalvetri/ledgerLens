/**
 * Runs drizzle migrations as the owner role, then (re)applies RLS policies + definer functions,
 * and ensures object-storage buckets exist.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';

const here = dirname(fileURLToPath(import.meta.url));
const url = process.env.DATABASE_ADMIN_URL;
if (!url) throw new Error('DATABASE_ADMIN_URL is not set');

const client = postgres(url, { max: 1, onnotice: () => {} });
const db = drizzle(client);
await migrate(db, { migrationsFolder: join(here, '../drizzle') });
await client.unsafe(readFileSync(join(here, '../sql/rls.sql'), 'utf8'));

await client.end();
console.log('migrations + rls applied');

if (process.env.S3_ENDPOINT && process.env.S3_BUCKET) {
  const { ensureBuckets } = await import('./buckets');
  await ensureBuckets();
}
