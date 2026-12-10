/**
 * parse-text (§5.2): a WhatsApp text message → book entry, by rules only (no AI, not even as a fallback).
 * Normal chat ("ok sir") becomes `not_entry` and is hidden. Anything uncertain goes to Review with flags.
 */
import { parseTextEntry, textAutoApprove, type TextEntry } from '@ledgerlens/core';
import { and, captures, eq, firms, sql, withFirm } from '@ledgerlens/db';
import { logger, publish } from '@ledgerlens/server';
import { attachProof, decideMerge, insertEntry, pickAccount, promoteProof, scheduleRetally } from '@ledgerlens/server';
import { captionChecks } from '@ledgerlens/core/caption';
import { clients } from '@ledgerlens/db';
import { captionRaw, readCaption } from './caption';

const PAY_MODE = { cash: 'cash', upi: 'upi', card: 'card', bank: 'bank_transfer', unknown: 'unknown' } as const;

export type ParseTextOutcome =
  | { status: 'skipped'; reason: string }
  | { status: 'not_entry' }
  | { status: 'entry'; action: 'new' | 'attach' | 'promote' | 'ambiguous'; transactionId: string; reviewState: string; flags: string[] };

export async function parseTextCapture(firmId: string, captureId: string): Promise<ParseTextOutcome> {
  // The message is read as a caption first (company, purpose, party) and the reading stored — the same rules as a
  // caption sent with a file. Its company and purpose then go with the entry.
  const [pre] = await withFirm(firmId, (tx) => tx.select().from(captures).where(and(eq(captures.id, captureId), eq(captures.kind, 'text'))));
  const intent = pre ? await readCaption(firmId, pre) : null;
  const [own] = pre?.clientId ? await withFirm(firmId, (tx) => tx.select({ name: clients.name }).from(clients).where(eq(clients.id, pre.clientId!))) : [];
  // A typed message is its own evidence: only the company it names and its purpose are checked here.
  const said = intent ? captionChecks(intent, { amountPaise: null, direction: null, parties: [], clientNames: [own?.name] }) : null;
  const out = await withFirm(firmId, async (tx): Promise<ParseTextOutcome & { at?: Date; clientId?: string | null }> => {
    const [claimed] = await tx
      .update(captures)
      .set({ status: 'processing', attempts: sql`${captures.attempts} + 1` })
      .where(and(eq(captures.id, captureId), eq(captures.kind, 'text'), sql`${captures.status} in ('queued', 'received')`))
      .returning();
    if (!claimed) return { status: 'skipped', reason: 'not claimable' };
    const c = claimed;
    const [firm] = await tx.select({ settings: firms.settings }).from(firms).where(eq(firms.id, firmId));
    const tz = firm?.settings.timezone ?? 'Asia/Kolkata';
    const e: TextEntry = parseTextEntry(c.textBody ?? '', c.messageTs, firm?.settings.text_rules, tz);
    // A message that plainly reports a payment but gives no amount ("office rent paid through bank") is not chat:
    // it is kept as an entry waiting for the amount (Review asks the client), never hidden.
    const reportsPayment = !e.isEntry && !!c.clientId && !!intent && !intent.statement && !intent.ambiguous && (!!intent.direction || intent.advance === true) && (!!intent.head || !!intent.party || intent.advance === true);
    if (reportsPayment) {
      const accountId = await pickAccount(tx, firmId, c.clientId!, { direction: e.direction, textMode: e.mode, bankHint: e.bankHint });
      const id = await insertEntry(
        tx,
        {
          firmId,
          clientId: c.clientId!,
          clientGroupId: c.clientGroupId,
          captureId,
          source: 'text',
          amountPaise: null,
          txnAt: e.txnAt,
          direction: intent!.direction === 'in' ? 'inflow' : 'outflow',
          partyName: intent!.party,
          narration: (c.textBody ?? '').replace(/\s+/g, ' ').slice(0, 140),
          payMode: PAY_MODE[e.mode],
          accountId,
          accountSource: 'auto',
          txnStatus: 'success',
          provider: 'other',
          overallConfidence: 0.3,
          validationFlags: ['AMOUNT_MISSING', ...(said?.flags ?? [])],
          modelUsed: 'rules (text)',
          extractionRaw: { text: e, ...captionRaw(said) },
          reviewState: 'needs_review',
        },
        { captureId, kind: 'text' },
      );
      await tx.update(captures).set({ status: 'extracted', error: null }).where(eq(captures.id, captureId));
      return { status: 'entry', action: 'new', transactionId: id, reviewState: 'needs_review', flags: ['AMOUNT_MISSING'], at: e.txnAt, clientId: c.clientId };
    }
    if (!e.isEntry || e.amountPaise == null || !c.clientId) {
      await tx.update(captures).set({ status: 'not_entry', error: null }).where(eq(captures.id, captureId));
      return { status: 'not_entry' };
    }
    const accountId = await pickAccount(tx, firmId, c.clientId, { direction: e.direction, textMode: e.mode, bankHint: e.bankHint });
    const narration = (c.textBody ?? '').replace(/\s+/g, ' ').slice(0, 140);
    const payMode = PAY_MODE[e.mode];
    const flags = [...e.flags, ...(said?.flags ?? [])];
    let reviewState: 'auto_approved' | 'needs_review' = textAutoApprove(e) && !said?.flags.length ? 'auto_approved' : 'needs_review';

    // A message held for clarification (another company named) is never merged into an entry meanwhile.
    const { decision } = said?.flags.length
      ? { decision: { action: 'new' as const } }
      : await decideMerge(tx, firmId, { kind: 'text', clientId: c.clientId, amountPaise: e.amountPaise, direction: e.direction, txnAt: e.txnAt, merchant: e.partyName }, tz);
    if (decision.action === 'attach') {
      await attachProof(tx, { firmId, entryId: decision.entryId, captureId, kind: 'text', fill: { partyName: e.partyName, payMode, narration, accountId } });
      await tx.update(captures).set({ status: 'extracted', error: null }).where(eq(captures.id, captureId));
      return { status: 'entry', action: 'attach', transactionId: decision.entryId, reviewState: 'attached', flags, at: e.txnAt, clientId: c.clientId };
    }
    if (decision.action === 'promote') {
      // Only a manual entry ranks below a text message.
      await promoteProof(tx, { firmId, entryId: decision.entryId, captureId, kind: 'text', set: { partyName: e.partyName, narration, payMode, accountId } });
      await tx.update(captures).set({ status: 'extracted', error: null }).where(eq(captures.id, captureId));
      return { status: 'entry', action: 'promote', transactionId: decision.entryId, reviewState: 'promoted', flags, at: e.txnAt, clientId: c.clientId };
    }
    let extractionRaw: Record<string, unknown> = { text: e, ...captionRaw(said) };
    if (decision.action === 'ambiguous') {
      flags.push('POSSIBLE_SAME_PAYMENT');
      reviewState = 'needs_review';
      extractionRaw = { ...extractionRaw, candidates: decision.candidateIds };
    }
    const id = await insertEntry(
      tx,
      {
        firmId,
        clientId: c.clientId,
        clientGroupId: c.clientGroupId,
        captureId,
        source: 'text',
        amountPaise: e.amountPaise,
        txnAt: e.txnAt,
        direction: e.direction,
        partyName: e.partyName,
        payeeName: e.direction === 'outflow' ? e.partyName : null,
        payerName: e.direction === 'inflow' ? e.partyName : null,
        narration,
        payMode,
        accountId,
        accountSource: 'auto',
        txnStatus: 'success',
        provider: 'other',
        overallConfidence: e.confidence,
        validationFlags: flags,
        modelUsed: 'rules (text)',
        extractionRaw,
        reviewState,
      },
      { captureId, kind: 'text' },
    );
    await tx.update(captures).set({ status: 'extracted', error: null }).where(eq(captures.id, captureId));
    return { status: 'entry', action: decision.action === 'ambiguous' ? 'ambiguous' : 'new', transactionId: id, reviewState, flags, at: e.txnAt, clientId: c.clientId };
  });

  if (out.status === 'entry') {
    await withFirm(firmId, (tx) => scheduleRetally(tx, firmId, out.clientId ?? null, out.at ?? null, 'text-entry'));
    await publish(firmId, { type: 'capture', captureId, status: 'extracted', transactionId: out.transactionId, reviewState: out.reviewState });
  } else if (out.status === 'not_entry') {
    await publish(firmId, { type: 'capture', captureId, status: 'not_entry' });
  }
  logger.info({ firmId, captureId, ...out }, 'parse-text');
  const { at: _a, clientId: _c, ...ret } = out as ParseTextOutcome & { at?: Date; clientId?: string | null };
  void _a;
  void _c;
  return ret;
}
