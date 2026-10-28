import { decryptSecret } from '@ledgerlens/core';
import { eq, firms, type Tx } from '@ledgerlens/db';
import type { FirmSender } from './email';

/** Decrypted bring-your-own keys for a firm. Call inside withFirm; never log the result. */
export async function firmKeys(tx: Tx, firmId: string): Promise<{ anthropicKey: string | null; sender: FirmSender | null }> {
  const [f] = await tx
    .select({ a: firms.anthropicKeyEnc, r: firms.resendKeyEnc, from: firms.emailFrom })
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
  return { anthropicKey: dec(f?.a), sender: resendKey && f?.from ? { resendKey, from: f.from } : null };
}
