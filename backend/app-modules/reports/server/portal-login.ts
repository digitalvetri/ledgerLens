import 'server-only';
import { createHmac } from 'node:crypto';
import { z } from 'zod';
import { and, clients, eq, type Tx } from '@ledgerlens/db';
import { decryptSecret, encryptSecret, safeEqual } from '@ledgerlens/core';
import { audit } from '@ledgerlens/server';
import { env } from '../../shared/server/env';
import { HttpError } from '../../shared/server/context';

/** The username and password a client uses to open their report link. Set by the firm in Clients → Settings. */
export const portalLoginSchema = z.object({
  username: z.string().trim().min(3, 'Username needs at least 3 characters').max(60).regex(/^\S+$/, 'Username cannot contain spaces'),
  password: z.string().min(8, 'Password needs at least 8 characters').max(64).refine((p) => p === p.trim(), 'Password cannot start or end with a space'),
});

/** Encrypted row, for checking and signing; null when the firm has not set a login. */
async function stored(tx: Tx, firmId: string, clientId: string) {
  const [r] = await tx.select({ username: clients.portalUsername, enc: clients.portalPasswordEnc }).from(clients).where(and(eq(clients.firmId, firmId), eq(clients.id, clientId)));
  return r?.username && r.enc ? { username: r.username, enc: r.enc } : null;
}

export async function getPortalLogin(tx: Tx, firmId: string, clientId: string): Promise<{ username: string; password: string } | null> {
  const r = await stored(tx, firmId, clientId);
  return r ? { username: r.username, password: decryptSecret(r.enc, env().ENCRYPTION_KEY) } : null;
}

/** Saves the login. Saving the same values again changes nothing, so a signed-in client stays signed in. */
export async function setPortalLogin(tx: Tx, firmId: string, userId: string, clientId: string, input: z.infer<typeof portalLoginSchema>) {
  const cur = await getPortalLogin(tx, firmId, clientId);
  if (cur && cur.username === input.username && cur.password === input.password) return;
  const rows = await tx
    .update(clients)
    .set({ portalUsername: input.username, portalPasswordEnc: encryptSecret(input.password, env().ENCRYPTION_KEY) })
    .where(and(eq(clients.firmId, firmId), eq(clients.id, clientId)))
    .returning({ id: clients.id });
  if (!rows.length) throw new HttpError(404, 'client not found');
  await audit(tx, { firmId, actorUserId: userId, action: 'client.portal_login', entity: 'client', entityId: clientId });
}

/** What the sign-in cookie must hold: null when no login is set. It changes with the username or password, which signs everyone out. */
export async function portalCookieValue(tx: Tx, firmId: string, clientId: string, linkId: string): Promise<string | null> {
  const r = await stored(tx, firmId, clientId);
  return r ? createHmac('sha256', env().ENCRYPTION_KEY).update(`portal:${linkId}:${r.username}:${r.enc}`).digest('base64url') : null;
}

export async function checkPortalLogin(tx: Tx, firmId: string, clientId: string, username: string, password: string): Promise<boolean> {
  const cur = await getPortalLogin(tx, firmId, clientId);
  if (!cur) return false;
  const u = safeEqual(username.trim().toLowerCase(), cur.username.toLowerCase());
  const p = safeEqual(password, cur.password);
  return u && p;
}
