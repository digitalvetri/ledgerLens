import { z } from 'zod';
import { encryptSecret } from '@ledgerlens/core';
import { eq, firms } from '@ledgerlens/db';
import { audit, releaseAwaitingKey } from '@ledgerlens/server';
import { hint, verifyAnthropicKey, verifyResendKey } from '../../../../api-keys';
import { apiFirm, HttpError, route } from '../../../../../../shared/server/context';

const schema = z.object({
  anthropicKey: z.string().trim().min(1).optional(),
  resendKey: z.string().trim().min(1).optional(),
  emailFrom: z.string().trim().max(200).optional(),
});

/**
 * Save the firm's own provider keys (one-time licence: firms pay Anthropic / Resend directly).
 * Keys are checked with the provider, stored AES-256-GCM encrypted and never returned — only a 4-char hint.
 * Saving the Anthropic key releases screenshots that were waiting for it.
 */
export const PUT = route(async (req: Request) => {
  const c = await apiFirm('manage_settings');
  const b = schema.parse(await req.json());
  const enc = (v: string) => encryptSecret(v, process.env.ENCRYPTION_KEY!);
  const set: Partial<typeof firms.$inferInsert> = {};
  const checks: Record<string, string> = {};
  if (b.anthropicKey) {
    const v = await verifyAnthropicKey(b.anthropicKey);
    if (!v.ok) throw new HttpError(400, v.error, { field: 'anthropicKey' });
    Object.assign(set, { anthropicKeyEnc: enc(b.anthropicKey), anthropicKeyHint: hint(b.anthropicKey), anthropicKeyVerifiedAt: new Date() });
    checks.anthropic = v.detail;
  }
  if (b.resendKey) {
    if (!b.emailFrom && !c.firm.emailFrom) throw new HttpError(400, 'Add the “From” address for your Resend domain too', { field: 'emailFrom' });
    const v = await verifyResendKey(b.resendKey);
    if (!v.ok) throw new HttpError(400, v.error, { field: 'resendKey' });
    Object.assign(set, { resendKeyEnc: enc(b.resendKey), resendKeyHint: hint(b.resendKey) });
    checks.resend = v.detail;
  }
  if (b.emailFrom !== undefined) {
    if (b.emailFrom && !/^([^<>]+<)?[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+>?$/.test(b.emailFrom)) throw new HttpError(400, 'Use an address like “Sharma & Associates <ledger@yourfirm.in>”', { field: 'emailFrom' });
    set.emailFrom = b.emailFrom || null;
  }
  if (!Object.keys(set).length) throw new HttpError(400, 'Nothing to save');
  const released = await c.db(async (tx) => {
    await tx.update(firms).set(set).where(eq(firms.id, c.firmId));
    await audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: 'settings.api_keys_update', entity: 'firm', entityId: c.firmId, meta: { anthropic: !!b.anthropicKey, resend: !!b.resendKey, emailFrom: b.emailFrom !== undefined } });
    return b.anthropicKey ? releaseAwaitingKey(tx, c.firmId) : 0;
  });
  return Response.json({ ok: true, checks, released });
});

/** Remove a key. Without an Anthropic key new screenshots are stored and wait (nothing is lost). */
export const DELETE = route(async (req: Request) => {
  const c = await apiFirm('manage_settings');
  const which = new URL(req.url).searchParams.get('key');
  if (which !== 'anthropic' && which !== 'resend') throw new HttpError(400, 'key must be anthropic or resend');
  await c.db(async (tx) => {
    await tx
      .update(firms)
      .set(which === 'anthropic' ? { anthropicKeyEnc: null, anthropicKeyHint: null, anthropicKeyVerifiedAt: null } : { resendKeyEnc: null, resendKeyHint: null })
      .where(eq(firms.id, c.firmId));
    await audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: `settings.api_key_remove`, entity: 'firm', entityId: c.firmId, meta: { key: which } });
  });
  return Response.json({ ok: true });
});
