import { isLinkEvery, linkDue, type LinkSchedule } from '@ledgerlens/core';
import { and, clients, eq, isNotNull, isNull, system, withFirm } from '@ledgerlens/db';
import { istNow } from '@ledgerlens/core';
import { logger, sendClientLinkToGroup } from '@ledgerlens/server';

type Send = typeof sendClientLinkToGroup;

/**
 * Hourly: clients whose report link is due today ("Send automatically" in Share with client) get it in their WhatsApp
 * group. Sent once per date: the date is recorded before sending, so a retry or a second worker never sends twice.
 * A send that fails is noted on the client and tried again on the next scheduled date.
 */
export async function runLinkSchedules(now = new Date(), send: Send = sendClientLinkToGroup, onlyFirmIds?: string[]) {
  let sent = 0, failed = 0;
  const today = istNow(now).date;
  for (const firmId of onlyFirmIds ?? (await system.listFirmIds())) {
    const rows = await withFirm(firmId, (tx) =>
      tx.select({ id: clients.id, every: clients.linkWaEvery, day: clients.linkWaDay, month: clients.linkWaMonth, from: clients.linkWaFrom, lastSent: clients.linkWaLastSent })
        .from(clients).where(and(eq(clients.firmId, firmId), isNotNull(clients.linkWaEvery), isNull(clients.archivedAt))));
    for (const r of rows) {
      if (!r.day || !r.from || !isLinkEvery(r.every)) continue;
      const s: LinkSchedule = { every: r.every, day: r.day, month: r.month, from: r.from, lastSent: r.lastSent };
      if (!linkDue(s, now)) continue;
      // Claim the date: only the run that moves last_sent sends.
      const claimed = await withFirm(firmId, (tx) =>
        tx.update(clients).set({ linkWaLastSent: today, linkWaLastError: null })
          .where(and(eq(clients.id, r.id), r.lastSent ? eq(clients.linkWaLastSent, r.lastSent) : isNull(clients.linkWaLastSent))).returning({ id: clients.id }));
      if (!claimed.length) continue;
      try {
        await send(firmId, r.id, { action: 'share_link.whatsapp_scheduled' });
        sent++;
      } catch (e) {
        failed++;
        const why = (e as Error).message;
        await withFirm(firmId, (tx) => tx.update(clients).set({ linkWaLastError: `${today}: ${why}` }).where(eq(clients.id, r.id)));
        logger.warn({ firmId, clientId: r.id, err: why }, 'scheduled report link not sent');
      }
    }
  }
  return { sent, failed };
}
