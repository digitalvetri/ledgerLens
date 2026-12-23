import { decryptSecret } from '@ledgerlens/core';
import { appDb, eq, firms, platformSecrets, type Db, type Tx } from '@ledgerlens/db';
import type { FirmSender } from './email';

/** The one AI key every User login shares; the admin saves it once (Admin → Organizations). */
export const USER_AI_KEY = 'user_ai_key';
export async function sharedUserKey(db: Db | Tx = appDb()): Promise<{ enc: string; hint: string | null } | null> {
  const [s] = await db.select({ enc: platformSecrets.valueEnc, hint: platformSecrets.hint }).from(platformSecrets).where(eq(platformSecrets.key, USER_AI_KEY));
  return s ?? null;
}

/** Decrypted bring-your-own keys for a firm; a User login (kind 'user') reads with the shared key. Call inside withFirm; never log the result. */
export async function firmKeys(tx: Tx, firmId: string): Promise<{ anthropicKey: string | null; sender: FirmSender | null }> {
  const [f] = await tx
    .select({ kind: firms.kind, a: firms.anthropicKeyEnc, r: firms.resendKeyEnc, from: firms.emailFrom })
    .from(firms)
    .where(eq(firms.id, firmId));
  const key = process.env.ENCRYPTION_KEY!;
  const dec = (v: string | null | undefined) => {
    if (!v) return null;
    try {
      return decryptSecret(v, key);
    } catch {
      return null; // test placeholders / rotated encryption key → treated as missing
    }
  };
  const resendKey = dec(f?.r);
  const shared = f?.kind === 'user' ? dec((await sharedUserKey(tx))?.enc) : null;
  return { anthropicKey: shared ?? dec(f?.a), sender: resendKey && f?.from ? { resendKey, from: f.from } : null };
}
