import {
  and,
  captures,
  count,
  eq,
  exportSchedules,
  exports,
  firms,
  gte,
  inArray,
  isNull,
  lt,
  memberships,
  system,
  user,
  waConnections,
  withFirm,
  isNotNull,
} from '@ledgerlens/db';
import { audit, deleteObjects, enqueue, evolution, firmKeys, isDue, logger, previousPeriod, publish, sendEmail, syncGroups } from '@ledgerlens/server';
import { emails } from '@ledgerlens/server/emails';

const appUrl = () => process.env.APP_URL ?? 'http://localhost:3000';

async function adminEmails(firmId: string) {
  return withFirm(firmId, async (tx) =>
    (
      await tx
        .select({ email: user.email })
        .from(memberships)
        .innerJoin(user, eq(user.id, memberships.userId))
        .where(and(eq(memberships.firmId, firmId), eq(memberships.status, 'active'), inArray(memberships.role, ['owner', 'admin'])))
    ).map((r) => r.email),
  );
}

/** Every 10 min (§7): ping instance state; flip status; alert admins once per disconnect. */
export async function waHealth() {
  const evo = evolution();
  let checked = 0;
  for (const firmId of await system.listFirmIds()) {
    const conns = await withFirm(firmId, (tx) => tx.select().from(waConnections).where(and(eq(waConnections.firmId, firmId), inArray(waConnections.status, ['connected', 'disconnected']))));
    for (const c of conns) {
      checked++;
      const state = await evo.connectionState(c.evolutionInstance).catch(() => 'unknown' as const);
      if (state === 'open') {
        await withFirm(firmId, (tx) => tx.update(waConnections).set({ status: 'connected', lastSeenAt: new Date(), disconnectedAt: null }).where(eq(waConnections.id, c.id)));
        if (c.status !== 'connected') await publish(firmId, { type: 'wa', connectionId: c.id, status: 'connected' });
      } else if (state !== 'unknown' && c.status === 'connected') {
        await withFirm(firmId, (tx) => tx.update(waConnections).set({ status: 'disconnected', disconnectedAt: new Date() }).where(eq(waConnections.id, c.id)));
        await publish(firmId, { type: 'wa', connectionId: c.id, status: 'disconnected' });
      }
      // one alert per disconnect episode
      const fresh = await withFirm(firmId, async (tx) => (await tx.select().from(waConnections).where(eq(waConnections.id, c.id)))[0]);
      if (fresh && fresh.status !== 'connected' && fresh.disconnectedAt) {
        const alertKey = `wa-alert:${c.id}:${fresh.disconnectedAt.getTime()}`;
        const { redis } = await import('@ledgerlens/server');
        if (await redis().set(alertKey, '1', 'EX', 7 * 86400, 'NX')) {
          const [f] = await withFirm(firmId, (tx) => tx.select({ name: firms.name, kind: firms.kind }).from(firms).where(eq(firms.id, firmId)));
          const own = f?.kind === 'user';
          // A User who cancelled before scanning never had a number: nothing to tell them.
          if (own && !fresh.phoneNumber) continue;
          const m = await emails.waDisconnected({ firmName: f?.name ?? '', phone: fresh.phoneNumber, url: `${appUrl()}${own ? '/my/settings' : '/settings/whatsapp'}`, own });
          const { sender } = await withFirm(firmId, (tx) => firmKeys(tx, firmId));
          await sendEmail({ to: await adminEmails(firmId), ...m }, sender);
          logger.warn({ firmId, connectionId: c.id }, 'wa disconnected — admins emailed');
        }
      }
    }
  }
  return { checked };
}

/** Daily group refresh (bot-admin status + invite codes) for every connected number. */
export async function dailyGroupSync() {
  let n = 0;
  for (const firmId of await system.listFirmIds()) {
    const conns = await withFirm(firmId, (tx) => tx.select({ id: waConnections.id }).from(waConnections).where(and(eq(waConnections.firmId, firmId), eq(waConnections.status, 'connected'))));
    for (const c of conns) {
      await enqueue('group-sync', { firmId, connectionId: c.id });
      n++;
    }
  }
  return { queued: n };
}

export async function groupSync(firmId: string, connectionId: string) {
  return syncGroups(firmId, connectionId);
}

/**
 * Hourly: firms with screenshots waiting for an AI key get one reminder email per day (admins). Usage counters
 * themselves are written by the extract job; this only nudges, it never blocks.
 */
export async function usageRollup() {
  const out = { reminded: 0 };
  const day = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  for (const firmId of await system.listFirmIds()) {
    const r = await withFirm(firmId, async (tx) => {
      const [{ n }] = (await tx.select({ n: count() }).from(captures).where(and(eq(captures.firmId, firmId), eq(captures.status, 'awaiting_key')))) as [{ n: number }];
      const [f] = await tx.select({ name: firms.name }).from(firms).where(eq(firms.id, firmId));
      return { held: n, name: f?.name ?? '' };
    });
    if (!r.held) continue;
    const { redis } = await import('@ledgerlens/server');
    if (!(await redis().set(`key-reminder:${firmId}:${day}`, '1', 'EX', 2 * 86400, 'NX'))) continue;
    const m = await emails.aiKeyMissing({ firmName: r.name, held: r.held, url: `${appUrl()}/settings/api-keys` });
    await sendEmail({ to: await adminEmails(firmId), ...m });
    out.reminded++;
  }
  return out;
}

/** Retention (§15 DPDP): delete screenshots older than the firm's setting. Ledger rows are kept. */
export async function mediaCleanup(onlyFirmId?: string) {
  const res = { deleted: 0 };
  const ids = onlyFirmId ? [onlyFirmId] : await system.listFirmIds(true);
  for (const firmId of ids) {
    const months = await withFirm(firmId, async (tx) => (await tx.select({ s: firms.settings }).from(firms).where(eq(firms.id, firmId)))[0]?.s.retention_months ?? 24);
    const cutoff = new Date();
    cutoff.setUTCMonth(cutoff.getUTCMonth() - months);
    for (;;) {
      const batch = await withFirm(firmId, (tx) =>
        tx
          .select({ id: captures.id, imageKey: captures.imageKey, originalKey: captures.originalKey })
          .from(captures)
          .where(and(eq(captures.firmId, firmId), lt(captures.messageTs, cutoff), isNull(captures.imageDeletedAt), isNotNull(captures.imageKey)))
          .limit(500),
      );
      if (!batch.length) break;
      await deleteObjects(batch.flatMap((b) => [b.imageKey, b.originalKey].filter((k): k is string => !!k)));
      await withFirm(firmId, async (tx) => {
        await tx.update(captures).set({ imageDeletedAt: new Date() }).where(inArray(captures.id, batch.map((b) => b.id)));
        await audit(tx, { firmId, action: 'retention.delete_images', entity: 'capture', meta: { count: batch.length, cutoff: cutoff.toISOString(), months } });
      });
      res.deleted += batch.length;
    }
  }
  return res;
}

/** Hourly: run due export schedules (e.g. "1st of every month → all groups for last month → email ZIP link"). */
export async function runSchedules(now = new Date()) {
  let ran = 0;
  for (const firmId of await system.listFirmIds()) {
    const due = await withFirm(firmId, async (tx) => {
      const rows = await tx.select().from(exportSchedules).where(and(eq(exportSchedules.firmId, firmId), eq(exportSchedules.active, true)));
      return rows.filter((s) => isDue(s, now));
    });
    for (const s of due) {
      const lastPeriod = previousPeriod(now, s.frequency);
      const { start, end } = lastPeriod;
      const exp = await withFirm(firmId, async (tx) => {
        const [e] = await tx
          .insert(exports)
          .values({ firmId, scope: 'all_groups', kind: 'zip', periodStart: start, periodEnd: end, status: 'queued', scheduleId: s.id, requestedBy: s.createdBy, options: { emailTo: s.emailTo } })
          .returning({ id: exports.id });
        await tx.update(exportSchedules).set({ lastRunAt: now }).where(eq(exportSchedules.id, s.id));
        await audit(tx, { firmId, action: 'export.schedule_run', entity: 'export_schedule', entityId: s.id, meta: { exportId: e!.id } });
        return e!;
      });
      await enqueue('export', { firmId, exportId: exp.id }, { jobId: `export-${exp.id}` });
      ran++;
    }
  }
  return { ran };
}


/**
 * Captures that never finished their step (the job was lost — a worker restart, a Redis flush — or was held back by
 * the flood limit) are queued again, so no WhatsApp message stays at "received" with no outcome. Only captures
 * quiet for 15 minutes; each step claims its capture atomically, so a capture still being worked on is never read
 * twice. Captures older than 3 days are left alone. A capture tried 5 times is left as it is (its error shows).
 */
export async function requeueStuckCaptures(now = new Date()) {
  const quiet = new Date(now.getTime() - 15 * 60_000);
  // Only recent captures: an old one left unread is a person's decision, not a lost job.
  const since = new Date(now.getTime() - 3 * 86_400_000);
  const stamp = Math.floor(now.getTime() / 600_000);
  let requeued = 0;
  for (const firmId of await system.listFirmIds()) {
    const rows = await withFirm(firmId, (tx) =>
      tx
        .select({ id: captures.id, kind: captures.kind, status: captures.status, imageKey: captures.imageKey, originalKey: captures.originalKey })
        .from(captures)
        .where(and(eq(captures.firmId, firmId), inArray(captures.status, ['received', 'queued', 'processing']), lt(captures.updatedAt, quiet), gte(captures.createdAt, since), lt(captures.attempts, 5)))
        .limit(500),
    );
    for (const r of rows) {
      const opts = { attempts: 5, backoff: { type: 'exponential' as const, delay: 2000 } };
      if (r.kind === 'text') await enqueue('parse-text', { firmId, captureId: r.id }, { jobId: `text-${r.id}-sweep-${stamp}`, ...opts });
      else if (!r.imageKey && !r.originalKey) await enqueue('ingest-media', { firmId, captureId: r.id }, { jobId: `ingest-${r.id}-sweep-${stamp}`, ...opts });
      else await enqueue('extract', { firmId, captureId: r.id }, { jobId: `extract-${r.id}-sweep-${stamp}`, ...opts });
      requeued++;
    }
    if (rows.length) logger.warn({ firmId, requeued: rows.length }, 'stuck captures queued again');
  }
  return { requeued };
}
