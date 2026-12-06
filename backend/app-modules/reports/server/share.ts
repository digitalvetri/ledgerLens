import 'server-only';
import { hash } from '@node-rs/argon2';
import { and, clients, eq, shareLinks, type Tx } from '@ledgerlens/db';
import { encryptSecret } from '@ledgerlens/core';
import { audit, createSnapshot, enqueue, hashShareToken, newShareToken } from '@ledgerlens/server';
import { env } from '../../shared/server/env';
import { HttpError } from '../../shared/server/context';

export const appUrl = () => (process.env.APP_URL ?? 'http://localhost:3000').replace(/\/$/, '');
export const shareUrl = (token: string) => `${appUrl()}/c/${token}`;

export interface CreateLinkInput {
  clientId: string;
  from: string;
  to: string;
  accountIds: string[];
  mode: 'live' | 'snapshot';
  pin?: string | null;
  expiresDays?: number | null;
  showProofs: boolean;
  allowPeriodChange: boolean;
  periodPreset?: string | null;
  /** Keep the link so it can be copied again ("Share with client"). Other links are shown once. */
  keepToken?: boolean;
}

/** Creates a share link; returns the raw token ONCE (only its sha256 is stored). */
export async function createShareLink(tx: Tx, firmId: string, userId: string, b: CreateLinkInput) {
  const [cl] = await tx.select({ id: clients.id }).from(clients).where(and(eq(clients.firmId, firmId), eq(clients.id, b.clientId)));
  if (!cl) throw new HttpError(404, 'client not found');
  const token = newShareToken();
  const snapshot = b.mode === 'snapshot' ? await createSnapshot(tx, { firmId, clientId: b.clientId, from: b.from, to: b.to, accountIds: b.accountIds, createdBy: userId }) : null;
  const [link] = await tx
    .insert(shareLinks)
    .values({
      firmId,
      clientId: b.clientId,
      tokenHash: hashShareToken(token),
      tokenEnc: b.keepToken ? encryptSecret(token, env().ENCRYPTION_KEY) : null,
      mode: b.mode,
      snapshotId: snapshot?.id ?? null,
      periodFrom: b.from,
      periodTo: b.to,
      periodPreset: b.mode === 'live' ? (b.periodPreset && b.periodPreset !== 'custom' ? b.periodPreset : null) : null,
      accountIds: b.accountIds,
      allowPeriodChange: b.mode === 'live' && b.allowPeriodChange,
      pinHash: b.pin ? await hash(b.pin) : null,
      expiresAt: b.expiresDays ? new Date(Date.now() + b.expiresDays * 86_400_000) : null,
      showProofs: b.showProofs,
      createdBy: userId,
    })
    .returning();
  await audit(tx, { firmId, actorUserId: userId, action: 'report.share_create', entity: 'share_link', entityId: link!.id, meta: { clientId: b.clientId, mode: b.mode, from: b.from, to: b.to, accountIds: b.accountIds, pin: !!b.pin, expiresDays: b.expiresDays ?? null, snapshotVersion: snapshot?.version ?? null } });
  if (snapshot) await enqueue('report-pdf', { firmId, snapshotId: snapshot.id, linkId: link!.id }, { jobId: `pdf-${link!.id}` });
  return { token, url: shareUrl(token), link: link!, version: snapshot?.version ?? null };
}
