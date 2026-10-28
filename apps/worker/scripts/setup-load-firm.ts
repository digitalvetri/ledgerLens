/**
 * Creates a scratch firm with 60 mapped groups and a known webhook secret for the k6 burst test.
 * Prints JSON { connectionId, secret, groups } consumed by webhook-burst.js.
 *   pnpm --filter @ledgerlens/worker exec tsx --env-file=../../.env scripts/setup-load-firm.ts > .artifacts/k6-target.json
 */
import { randomBytes } from 'node:crypto';
import { encryptSecret } from '@ledgerlens/core';
import { closeAppDb } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';

const secret = randomBytes(24).toString('hex');
const { firmId } = await makeFirm({ name: 'k6 load test' });
const first = await makeGroup(firmId, { webhookSecretEnc: encryptSecret(secret, process.env.ENCRYPTION_KEY!), name: 'load-0' });
const groups = [first.groupJid];
for (let i = 1; i < 60; i++) groups.push((await makeGroup(firmId, { connectionId: first.connectionId, name: `load-${i}` })).groupJid);
console.log(JSON.stringify({ firmId, connectionId: first.connectionId, secret, groups }));
await closeAppDb();
