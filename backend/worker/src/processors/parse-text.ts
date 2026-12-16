/**
 * parse-text (§5.2): a WhatsApp text message → book entry, by rules only (no AI, not even as a fallback).
 * Normal chat ("ok sir") becomes `not_entry` and is hidden. Anything uncertain goes to Review with flags.
 */
import { randomUUID } from 'node:crypto';
import { ownBankAccount, parseTextEntry, textAutoApprove, type TextEntry } from '@ledgerlens/core';
import { and, captures, entryProofs, eq, firms, sql, transactions, withFirm } from '@ledgerlens/db';
import { logger, publish } from '@ledgerlens/server';
import { attachProof, clientAccounts, decideMerge, entryOfQuoted, insertEntry, pairCashLeg, pickAccount, promoteProof, scheduleRetally } from '@ledgerlens/server';
import { captionChecks, isInstruction, type CaptionIntent } from '@ledgerlens/core/caption';
import { EXPENSE_HEAD_WORDS } from '@ledgerlens/core/expense-heads';
import { clients, gte, ne, notInArray, type Tx } from '@ledgerlens/db';
import { captionRaw, readCaption } from './caption';

const PAY_MODE = { cash: 'cash', upi: 'upi', card: 'card', bank: 'bank_transfer', unknown: 'unknown' } as const;

/** Moved no money: kept as its own entry, never taken for a payment. */
const BILL_KINDS = new Set(['sale', 'purchase', 'sale_return', 'purchase_return']);
type Plan = {
  direction: 'inflow' | 'outflow';
  partyName: string | null;
  billKind: string | null;
  payMode: (typeof PAY_MODE)[keyof typeof PAY_MODE];
  accountId: string | null;
  contra: boolean;
  flags: string[];
};

/**
 * The message as an entry: the two readings of it put together — the amount, date and bank (text-entry) and what it
 * means in the books (caption: which voucher, whose account). What cannot be booked from the words is flagged.
 */
async function planOf(tx: Tx, firmId: string, clientId: string, e: TextEntry, intent: CaptionIntent | null, saidFlags: string[]): Promise<Plan> {
  const acct = intent?.acct;
  let flags = [...new Set([...e.flags, ...saidFlags])];
  if (acct?.sure) flags = flags.filter((f) => f !== 'DIRECTION_GUESSED');
  // The words of an expense ("paid electricity bill") are not a person.
  const isHead = (n: string | null) => !!n && n.toLowerCase().split(/\s+/).every((w) => !!EXPENSE_HEAD_WORDS[w]);
  const isOwnBank = !!e.partyName && e.partyName.toLowerCase() === intent?.ownBankName?.toLowerCase();
  let partyName = isOwnBank ? (intent?.party ?? null) : isHead(e.partyName) ? (isHead(intent?.party ?? null) ? null : (intent?.party ?? null)) : (e.partyName ?? intent?.party ?? null);
  const kind = acct?.kind ?? null;
  const direction = !acct || !kind || !acct.sure ? e.direction
    : kind === 'contra' ? (acct.contra!.from === 'bank' ? 'outflow' as const : 'inflow' as const)
    : kind === 'receipt' || kind === 'sale' || kind === 'purchase_return' ? 'inflow' as const : 'outflow' as const;
  const billKind = acct?.sure && kind && (BILL_KINDS.has(kind) || kind === 'journal') ? kind : null;
  if (billKind || kind === 'contra') partyName = kind === 'contra' ? null : partyName;
  if (acct?.ownMove) partyName = null; // a move between own accounts pays nobody
  if (acct?.needsParty && !partyName) flags.push('PARTY_MISSING');
  let payMode: Plan['payMode'] = PAY_MODE[e.mode];
  let accountId: string | null;
  if (kind === 'contra') {
    payMode = 'unknown';
    const accts = await clientAccounts(tx, firmId, clientId);
    const banks = accts.filter((a) => a.kind === 'bank' && !a.archived);
    const pick = (hint: { bankName: string | null; last4: string | null } | null) => pickAccount(tx, firmId, clientId, { direction, textMode: 'bank', bankHint: hint });
    const c = acct!.contra!;
    if (c.from === 'bank' && c.to === 'bank') {
      const find = (bank: string | null | undefined, type: 'current' | 'savings' | null | undefined, id: string | null | undefined) =>
        id || c.fromType || c.toType ? ownBankAccount(accts, { id, bank, type }) : pick({ bankName: bank ?? null, last4: null });
      accountId = await find(c.fromBank, c.fromType, c.fromId);
      const to = await find(c.toBank, c.toType, c.toId);
      // Between the client's own banks only: a bank that is not one of them may be someone else's account.
      if (!accountId || !to || accountId === to) flags.push('BANK_UNCLEAR');
    } else if (c.fromType || c.toType || c.fromId || c.toId) {
      accountId = ownBankAccount(accts, c.from === 'bank' ? { id: c.fromId, bank: c.fromBank, type: c.fromType } : { id: c.toId, bank: c.toBank, type: c.toType });
      if (!accountId) flags.push('BANK_UNCLEAR');
    } else accountId = (await pick(e.bankHint)) ?? (!e.bankHint && banks.length === 1 ? banks[0]!.id : null);
  } else if (billKind && payMode !== 'cash') {
    payMode = 'unknown'; // on credit: no bank or cash moved yet
    accountId = null;
  } else if (payMode !== 'cash' && intent?.accountId) {
    // The message names the client's own account ("deposited in Shop bank").
    accountId = ownBankAccount(await clientAccounts(tx, firmId, clientId), { id: intent.accountId });
    if (payMode === 'unknown') payMode = 'bank_transfer';
  } else accountId = await pickAccount(tx, firmId, clientId, { direction, textMode: e.mode, bankHint: e.bankHint });
  return { direction, partyName, billKind, payMode, accountId, contra: kind === 'contra', flags: [...new Set(flags)] };
}
const planApproved = (e: TextEntry, p: Plan) => textAutoApprove({ ...e, flags: p.flags });

/** Both sides of a move between two of the client's own banks or bank and cash. */
async function pairContra(tx: Tx, firmId: string, entryId: string, intent: CaptionIntent | null) {
  const c = intent?.acct?.contra;
  if (c && !(c.from === 'bank' && c.to === 'bank')) await pairCashLeg(tx, firmId, entryId);
}

/** A message that explains an entry already in the Ledger: its meaning goes on the entry when nothing said it before. */
export async function explainEntry(tx: Tx, entryId: string, caption: object | undefined): Promise<void> {
  if (!caption) return;
  await tx.update(transactions)
    .set({ extractionRaw: sql`coalesce(${transactions.extractionRaw}, '{}'::jsonb) || ${JSON.stringify({ caption })}::jsonb` })
    .where(and(eq(transactions.id, entryId), sql`${transactions.reviewedBy} is null`, sql`${transactions.extractionRaw}->'caption' is null`));
}

const partyOf = (intent: CaptionIntent | null, e: TextEntry) => intent?.party ?? e.partyName ?? null;

/** Words on a bank line that name no one. */
const LINE_WORDS = /^(neft|imps|rtgs|upi|cheque|deposit|transfer|payment|paid|received|bank|cash|from|advance|salary|rent|refund|settlement|charges|mart|store|stores|traders|services|house|home|office|personal|january|february|march|april|june|july|august|september|october|november|december)$/;

/** The one bank line in Suspense (no proof, no party, no one's decision) of this amount that names someone the message names. */
async function unexplainedLine(tx: Tx, firmId: string, clientId: string, p: { amountPaise: number; direction: 'inflow' | 'outflow' | 'unknown' | null; at: Date; dated: boolean; words: string }) {
  const DAY = 86_400_000;
  const rows = await tx.select({ id: transactions.id, txnAt: transactions.txnAt, direction: transactions.direction, narration: transactions.narration }).from(transactions)
    .where(and(eq(transactions.firmId, firmId), eq(transactions.clientId, clientId), eq(transactions.source, 'statement'), eq(transactions.amountPaise, p.amountPaise),
      notInArray(transactions.reviewState, ['rejected', 'duplicate']), sql`${transactions.category} is null and ${transactions.reviewedBy} is null and ${transactions.transferId} is null`,
      sql`coalesce(${transactions.partyName}, '') = ''`, sql`coalesce(${transactions.extractionRaw} -> 'caption', 'null'::jsonb) = 'null'::jsonb`,
      // A message that gives no date answers about a recent line; one that does means that day.
      gte(transactions.txnAt, new Date(p.at.getTime() - (p.dated ? 1.5 : 45) * DAY)), sql`${transactions.txnAt} <= ${new Date(p.at.getTime() + 1.5 * DAY).toISOString()}::timestamptz`));
  const names = (s: string | null) => new Set(String(s ?? '').toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 4 && !LINE_WORDS.test(w) && !EXPENSE_HEAD_WORDS[w]));
  const said = names(p.words);
  const hits = rows.filter((r) => (!p.direction || p.direction === 'unknown' || r.direction === p.direction) && [...names(r.narration)].some((w) => said.has(w)));
  return hits.length === 1 ? hits[0]! : null;
}

export type ParseTextOutcome =
  | { status: 'skipped'; reason: string }
  | { status: 'not_entry' }
  | { status: 'entry'; action: 'new' | 'attach' | 'promote' | 'ambiguous'; transactionId: string; reviewState: string; flags: string[] };

/**
 * `fromCaption`: a photo that is no payment proof or bill itself, whose caption reports the payment in full: the
 * caption is read exactly like a typed message (the photo stays as the entry's attachment).
 */
export async function parseTextCapture(firmId: string, captureId: string, opts: { fromCaption?: boolean; printedDate?: Date | null } = {}): Promise<ParseTextOutcome> {
  const isMine = opts.fromCaption ? ne(captures.kind, 'text') : eq(captures.kind, 'text');
  // The message is read as a caption first (company, purpose, party) and the reading stored — the same rules as a
  // caption sent with a file. Its company and purpose then go with the entry.
  const [pre] = await withFirm(firmId, (tx) => tx.select().from(captures).where(and(eq(captures.id, captureId), isMine)));
  const intent = pre ? await readCaption(firmId, pre) : null;
  const [own] = pre?.clientId ? await withFirm(firmId, (tx) => tx.select({ name: clients.name }).from(clients).where(eq(clients.id, pre.clientId!))) : [];
  // A typed message is its own evidence: only the company it names and its purpose are checked here.
  const said = intent ? captionChecks(intent, { amountPaise: null, direction: null, parties: [], clientNames: [own?.name] }) : null;
  const out = await withFirm(firmId, async (tx): Promise<ParseTextOutcome & { at?: Date; clientId?: string | null }> => {
    const [claimed] = await tx
      .update(captures)
      .set({ status: 'processing', attempts: sql`${captures.attempts} + 1` })
      .where(and(eq(captures.id, captureId), isMine, opts.fromCaption ? sql`${captures.status} not in ('extracted', 'failed')` : sql`${captures.status} in ('queued', 'received')`))
      .returning();
    if (!claimed) return { status: 'skipped', reason: 'not claimable' };
    const c = claimed;
    const [firm] = await tx.select({ settings: firms.settings }).from(firms).where(eq(firms.id, firmId));
    const tz = firm?.settings.timezone ?? 'Asia/Kolkata';
    const body = (opts.fromCaption ? c.caption : c.textBody) ?? '';
    const e: TextEntry = parseTextEntry(intent?.readAs ?? body, c.messageTs, firm?.settings.text_rules, tz);
    // The caption gives no date of its own: the one written on the cheque in the photo is the entry's.
    if (opts.printedDate && e.txnAt.getTime() === c.messageTs.getTime()) e.txnAt = opts.printedDate;
    // A reply to a screenshot / bill already entered is about that entry ("this is for office rent").
    const quoted = opts.fromCaption ? null : await entryOfQuoted(tx, firmId, c.clientGroupId, c.quotedMessageId);
    if (quoted && quoted.clientId === c.clientId && quoted.captureId !== captureId && said && !said.flags.length && (e.isEntry ? e.amountPaise === quoted.amountPaise : isInstruction(intent))) {
      await attachProof(tx, { firmId, entryId: quoted.id, captureId, kind: 'text', fill: { partyName: intent?.party ?? null } });
      await explainEntry(tx, quoted.id, captionRaw(said).caption);
      await tx.update(captures).set({ status: 'extracted', error: null }).where(eq(captures.id, captureId));
      return { status: 'entry', action: 'attach', transactionId: quoted.id, reviewState: 'attached', flags: [], at: quoted.txnAt ?? undefined, clientId: c.clientId };
    }
    // A message that plainly reports a payment but gives no amount ("office rent paid through bank") is not chat:
    // it is kept as an entry waiting for the amount (Review asks the client), never hidden.
    const reportsPayment = !opts.fromCaption && !e.isEntry && !!c.clientId && !!intent && !intent.statement && !intent.ambiguous && (!!intent.direction || intent.advance === true) && (!!intent.head || !!intent.party || intent.advance === true);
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
    if (!e.isEntry || e.amountPaise == null || !c.clientId || (opts.fromCaption && !intent?.direction && !intent?.acct?.sure)) {
      await tx.update(captures).set({ status: opts.fromCaption ? 'not_payment' : 'not_entry', error: null }).where(eq(captures.id, captureId));
      return { status: 'not_entry' };
    }
    // "1250 refund, don't know": the client has no answer yet, so the bank line stays where it is (Suspense).
    if (!opts.fromCaption && !partyOf(intent, e) && /\b(don'?t know|do not know|no idea|not sure|don'?t remember|theriyal\w*|theriyath?u)\b/i.test(body)) {
      await tx.update(captures).set({ status: 'not_entry', error: null }).where(eq(captures.id, captureId));
      return { status: 'not_entry' };
    }
    const narration = body.replace(/\s+/g, ' ').slice(0, 140);
    const plan = await planOf(tx, firmId, c.clientId, e, intent, said?.flags ?? []);
    const { accountId, payMode, flags, direction, partyName, billKind } = plan;
    let reviewState: 'auto_approved' | 'needs_review' = planApproved(e, plan) ? 'auto_approved' : 'needs_review';

    // The very same words sent again within a day: a second payment, or the message sent twice? Only the client knows.
    const [again] = await tx.select({ id: transactions.id }).from(captures).innerJoin(transactions, eq(transactions.captureId, captures.id))
      .where(and(eq(captures.firmId, firmId), eq(captures.clientId, c.clientId), ne(captures.id, captureId), eq(captures.kind, 'text'), notInArray(transactions.reviewState, ['rejected', 'duplicate']),
        gte(captures.messageTs, new Date(c.messageTs.getTime() - 86_400_000)), sql`regexp_replace(lower(trim(${captures.textBody})), '\\s+', ' ', 'g') = ${body.trim().toLowerCase().replace(/\s+/g, ' ')}`)).limit(1);

    // An answer about a bank line nobody had explained ("Prakash lorry 7500"): the line's own entry takes the meaning,
    // no second entry. The amount, the direction and the person's name on the bank line must all agree, on one line only.
    if (!again && !said?.flags.length && !plan.contra && !billKind && payMode !== 'cash') {
      const dated = e.txnAt.getTime() !== c.messageTs.getTime();
      const line = await unexplainedLine(tx, firmId, c.clientId, { amountPaise: e.amountPaise, direction: flags.includes('DIRECTION_GUESSED') ? null : direction, at: e.txnAt, dated, words: body });
      if (line) {
        await attachProof(tx, { firmId, entryId: line.id, captureId, kind: 'text', fill: { partyName } });
        await explainEntry(tx, line.id, captionRaw(said).caption);
        await tx.update(transactions).set({ updatedAt: new Date() }).where(eq(transactions.id, line.id));
        await tx.update(captures).set({ status: 'extracted', error: null }).where(eq(captures.id, captureId));
        return { status: 'entry', action: 'attach', transactionId: line.id, reviewState: 'attached', flags: [], at: line.txnAt ?? e.txnAt, clientId: c.clientId };
      }
    }

    // Held for clarification, or no money moved (a journal, a move to the client's own cash): never merged meanwhile.
    const alone = !!said?.flags.length || plan.contra || billKind === 'journal' || flags.includes('PARTY_MISSING');
    const { decision } = again
      ? { decision: { action: 'ambiguous' as const, candidateIds: [again.id] } }
      : alone
        ? { decision: { action: 'new' as const } }
        : await decideMerge(tx, firmId, { kind: 'text', clientId: c.clientId, amountPaise: e.amountPaise, direction, txnAt: e.txnAt, merchant: partyName, ...(billKind ? { invoice: true, billKind } : {}) }, tz);
    if (decision.action === 'attach') {
      await attachProof(tx, { firmId, entryId: decision.entryId, captureId, kind: 'text', fill: { partyName, payMode, narration, accountId } });
      await explainEntry(tx, decision.entryId, captionRaw(said).caption);
      await tx.update(captures).set({ status: 'extracted', error: null }).where(eq(captures.id, captureId));
      return { status: 'entry', action: 'attach', transactionId: decision.entryId, reviewState: 'attached', flags, at: e.txnAt, clientId: c.clientId };
    }
    if (decision.action === 'promote') {
      // Only a manual entry ranks below a text message.
      await promoteProof(tx, { firmId, entryId: decision.entryId, captureId, kind: 'text', set: { partyName, narration, payMode, accountId } });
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
        direction,
        partyName,
        billKind,
        payeeName: direction === 'outflow' ? partyName : null,
        payerName: direction === 'inflow' ? partyName : null,
        // A journal moves no money: like a transfer, it is not counted as money in / out.
        ...(billKind === 'journal' ? { transferId: randomUUID() } : {}),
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
    if (plan.contra) await pairContra(tx, firmId, id, intent);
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

export type TextEditOutcome = ParseTextOutcome | { status: 'edited'; transactionId: string; reviewState: string };

/**
 * The sender edited the message: its entry is read again from the new words. Only an entry that is still this
 * message's alone is changed. One a person has reviewed, one matched with the bank, or one that other proofs stand
 * behind is left as it is.
 */
export async function applyTextEdit(firmId: string, captureId: string, text: string): Promise<TextEditOutcome> {
  const first = await withFirm(firmId, async (tx): Promise<{ skip: string } | { parse: true } | { entryId: string }> => {
    const [c] = await tx.select().from(captures).where(and(eq(captures.id, captureId), eq(captures.kind, 'text'))).for('update');
    if (!c) return { skip: 'no such message' };
    const words = { textBody: text, captionIntent: null };
    if (c.status === 'queued' || c.status === 'received' || c.status === 'not_entry') {
      await tx.update(captures).set({ ...words, status: 'queued' }).where(eq(captures.id, captureId));
      return { parse: true };
    }
    if (c.status !== 'extracted') return { skip: `message is ${c.status}` };
    const [t] = await tx.select().from(transactions).where(and(eq(transactions.captureId, captureId), eq(transactions.source, 'text'))).for('update');
    if (!t) return { skip: 'the message is proof of another entry' };
    if (t.reviewedBy || !['needs_review', 'auto_approved'].includes(t.reviewState)) return { skip: 'the entry was already reviewed' };
    const proofs = await tx.select({ captureId: entryProofs.captureId }).from(entryProofs).where(eq(entryProofs.transactionId, t.id));
    if (t.bankLineId || (t.transferId && t.billKind !== 'journal') || proofs.some((p) => p.captureId !== captureId)) return { skip: 'the entry is matched with other proof' };
    await tx.update(captures).set(words).where(eq(captures.id, captureId));
    return { entryId: t.id };
  });
  if ('skip' in first) {
    logger.info({ firmId, captureId, reason: first.skip }, 'message edit not applied');
    return { status: 'skipped', reason: first.skip };
  }
  if ('parse' in first) return parseTextCapture(firmId, captureId);

  const [c] = await withFirm(firmId, (tx) => tx.select().from(captures).where(eq(captures.id, captureId)));
  const intent = await readCaption(firmId, c!);
  const out = await withFirm(firmId, async (tx) => {
    const [firm] = await tx.select({ settings: firms.settings }).from(firms).where(eq(firms.id, firmId));
    const [own] = await tx.select({ name: clients.name }).from(clients).where(eq(clients.id, c!.clientId!));
    const said = intent ? captionChecks(intent, { amountPaise: null, direction: null, parties: [], clientNames: [own?.name] }) : null;
    const e = parseTextEntry(intent?.readAs ?? text, c!.messageTs, firm?.settings.text_rules, firm?.settings.timezone ?? 'Asia/Kolkata');
    const plan = await planOf(tx, firmId, c!.clientId!, e, intent, said?.flags ?? []);
    const { accountId, direction, partyName, billKind, payMode } = plan;
    const flags = [...plan.flags, ...(e.isEntry ? [] : ['AMOUNT_MISSING'])];
    const reviewState = planApproved(e, plan) ? ('auto_approved' as const) : ('needs_review' as const);
    const [t] = await tx
      .update(transactions)
      .set({
        amountPaise: e.amountPaise,
        txnAt: e.txnAt,
        direction,
        partyName,
        billKind,
        transferId: billKind === 'journal' ? randomUUID() : null,
        payeeName: direction === 'outflow' ? partyName : null,
        payerName: direction === 'inflow' ? partyName : null,
        narration: text.replace(/\s+/g, ' ').slice(0, 140),
        payMode,
        accountId,
        accountSource: 'auto',
        overallConfidence: e.confidence,
        validationFlags: flags,
        extractionRaw: { text: e, ...captionRaw(said), edited: true },
        reviewState,
      })
      .where(and(eq(transactions.id, first.entryId), sql`${transactions.reviewedBy} is null`))
      .returning({ id: transactions.id });
    if (!t) return null;
    if (plan.contra) await pairContra(tx, firmId, t.id, intent);
    await scheduleRetally(tx, firmId, c!.clientId, e.txnAt, 'text-entry');
    return { status: 'edited' as const, transactionId: t.id, reviewState };
  });
  if (!out) return { status: 'skipped', reason: 'the entry was already reviewed' };
  await publish(firmId, { type: 'capture', captureId, status: 'extracted', transactionId: out.transactionId, reviewState: out.reviewState });
  logger.info({ firmId, captureId, ...out }, 'message edit applied');
  return out;
}
