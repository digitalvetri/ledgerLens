/**
 * parse-text (§5.2): a WhatsApp text message → book entry, by rules only (no AI, not even as a fallback).
 * Normal chat ("ok sir") becomes `not_entry` and is hidden. Anything uncertain goes to Review with flags.
 */
import { randomUUID } from 'node:crypto';
import { inEnglish } from '@ledgerlens/core/tanglish';
import { ownBankAccount, parseTextEntry, textAutoApprove, type TextEntry } from '@ledgerlens/core';
import { and, auditLog, captures, entryProofs, eq, firms, sql, transactions, withFirm } from '@ledgerlens/db';
import { logger, publish, scheduleBooksSync } from '@ledgerlens/server';
import { attachProof, clientAccounts, decideMerge, entryOfQuoted, insertEntry, pairCashLeg, homeBankId, pickAccount, promoteProof, scheduleRetally } from '@ledgerlens/server';
import { explainedIn } from '@ledgerlens/server/bank-line-explained';
import { captionChecks, isInstruction, type CaptionIntent } from '@ledgerlens/core/caption';
import { EXPENSE_HEAD_WORDS } from '@ledgerlens/core/expense-heads';
import { clients, gte, ne, notInArray, type Tx } from '@ledgerlens/db';
import { captionRaw, readCaption } from './caption';
import { readBankSetup, saysOpeningBalance } from '@ledgerlens/core/bank-setup';
import { applyBankSetup } from './bank-setup';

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

/** The account the money moved in: the one the message names, else (no bank and no cash said) the bank whose opening was told. */
const accountOf = async (tx: Tx, firmId: string, clientId: string, e: TextEntry, direction: TextEntry['direction']) =>
  (await pickAccount(tx, firmId, clientId, { direction, textMode: e.mode, bankHint: e.bankHint })) ?? (e.mode === 'cash' || e.bankHint ? null : await homeBankId(tx, firmId, clientId));

/**
 * The message as an entry: the two readings of it put together — the amount, date and bank (text-entry) and what it
 * means in the books (caption: which voucher, whose account). What cannot be booked from the words is flagged.
 */
async function planOf(tx: Tx, firmId: string, clientId: string, e: TextEntry, intent: CaptionIntent | null, saidFlags: string[]): Promise<Plan> {
  const acct = intent?.acct;
  let flags = [...new Set([...e.flags, ...saidFlags])];
  if (acct?.sure) flags = flags.filter((f) => f !== 'DIRECTION_GUESSED');
  // "Need to pay 120 to Ram Traders": booked as owed, so there is nothing to ask.
  if (acct?.owed) flags = flags.filter((f) => f !== 'LOOKS_LIKE_REQUEST');
  // The words of an expense ("paid electricity bill") are not a person.
  const isHead = (n: string | null) => !!n && n.toLowerCase().split(/\s+/).every((w) => !!EXPENSE_HEAD_WORDS[w]);
  const isOwnBank = !!e.partyName && e.partyName.toLowerCase() === intent?.ownBankName?.toLowerCase();
  let partyName = isOwnBank ? (intent?.party ?? null) : isHead(e.partyName) ? (isHead(intent?.party ?? null) ? null : (intent?.party ?? null)) : (e.partyName ?? intent?.party ?? null);
  if (acct?.owed) partyName = intent?.party ?? null;
  const kind = acct?.kind ?? null;
  const direction = !acct || !kind || !acct.sure ? e.direction
    : kind === 'contra' ? (acct.contra!.from === 'bank' ? 'outflow' as const : 'inflow' as const)
    : kind === 'receipt' || kind === 'sale' || kind === 'purchase_return' || acct.owed === 'receivable' ? 'inflow' as const : 'outflow' as const;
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
    } else accountId = (await pick(e.bankHint)) ?? (e.bankHint ? null : banks.length === 1 ? banks[0]!.id : await homeBankId(tx, firmId, clientId));
  } else if (billKind && payMode !== 'cash') {
    payMode = 'unknown'; // on credit: no bank or cash moved yet
    accountId = null;
  } else if (payMode !== 'cash' && intent?.accountId) {
    // The message names the client's own account ("deposited in Shop bank").
    accountId = ownBankAccount(await clientAccounts(tx, firmId, clientId), { id: intent.accountId });
    if (payMode === 'unknown') payMode = 'bank_transfer';
  } else accountId = await accountOf(tx, firmId, clientId, e, direction);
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

type AskedLine = { id: string; txnAt: Date | null; amountPaise: number | null; direction: string | null; narration: string | null };
/** One question the firm put to the client's group about bank lines ("Ask"), with the lines still unexplained. */
type Ask = { at: Date; sentMessageId: string | null; count: number; open: AskedLine[] };

/** The questions of the last 45 days about this client's bank lines, latest first. */
async function askedLines(tx: Tx, firmId: string, c: { clientId: string; clientGroupId: string | null; messageTs: Date }): Promise<Ask[]> {
  const DAY = 86_400_000;
  const asks = await tx.select({ at: auditLog.createdAt, meta: auditLog.meta }).from(auditLog)
    .where(and(eq(auditLog.firmId, firmId), eq(auditLog.entity, 'client'), eq(auditLog.entityId, c.clientId), sql`${auditLog.action} in ('wa.ask_for_proof', 'wa.ask_suspense')`,
      gte(auditLog.createdAt, new Date(c.messageTs.getTime() - 45 * DAY)), sql`${auditLog.createdAt} <= ${new Date(c.messageTs.getTime() + 5_000).toISOString()}::timestamptz`))
    .orderBy(sql`${auditLog.createdAt} desc`).limit(200);
  type Meta = { groupId?: string; sentMessageId?: string | null; deLineIds?: string[]; lineIds?: string[]; txIds?: string[] };
  const mine = asks.map((a) => ({ at: a.at, m: (a.meta ?? {}) as Meta })).filter((a) => !a.m.groupId || !c.clientGroupId || a.m.groupId === c.clientGroupId);
  if (!mine.some((a) => a.m.deLineIds?.length || a.m.lineIds?.length || a.m.txIds?.length)) return [];
  const rows = await tx.select({ id: transactions.id, txnAt: transactions.txnAt, amountPaise: transactions.amountPaise, direction: transactions.direction, narration: transactions.narration, bankLineId: transactions.bankLineId,
    deLineIds: sql<string[]>`array(select m.id::text from de_bank_statement_lines m where m.import_batch = 'bl:' || ${transactions.bankLineId}::text and m.deleted_at is null)` }).from(transactions)
    .where(and(eq(transactions.firmId, firmId), eq(transactions.clientId, c.clientId), eq(transactions.source, 'statement'), notInArray(transactions.reviewState, ['rejected', 'duplicate']), sql`not ${explainedIn('transactions')}`));
  return mine.map(({ at, m }) => {
    const ids = new Set([...(m.deLineIds ?? []), ...(m.lineIds ?? []), ...(m.txIds ?? [])]);
    return { at, sentMessageId: m.sentMessageId ?? null, count: ids.size, open: rows.filter((r) => ids.has(r.id) || (!!r.bankLineId && ids.has(r.bankLineId)) || r.deLineIds.some((x) => ids.has(x))) };
  });
}

/** "will send tomorrow", "which one?": talk about the question, not an answer to it. */
const NOT_ANSWER = /\?|\b(will|send|sending|later|tomorrow|wait|which|what|why|when|how|call|check|checking|ask|asking|don'?t|do not|not|no idea|theriyal\w*|theriyath?u)\b/i;
/** Words that plainly say what money was for: "for X", "X fee". */
const SAYS_WHAT_FOR = /\bfor\s+(the\s+)?[a-z]{3,}|\b[a-z]{3,}\s+(fees?|charges?|expenses?|amount|amt)\b/i;

/**
 * An answer with no amount ("that is for breakage fee"): a reply to a question about one line, or the very first
 * message in the group after such a question (same day). Anything else is not taken as an answer.
 */
async function answeredWithoutAmount(tx: Tx, firmId: string, c: typeof captures.$inferSelect, asks: Ask[], intent: CaptionIntent | null, body: string): Promise<AskedLine | null> {
  if (!isInstruction(intent) || NOT_ANSWER.test(body)) return null;
  const quoted = c.quotedMessageId ? asks.find((a) => a.sentMessageId === c.quotedMessageId) : null;
  if (c.quotedMessageId) return quoted?.count === 1 ? (quoted.open[0] ?? null) : null;
  const last = asks[0];
  if (!c.clientGroupId || !last || last.count !== 1 || !last.open[0] || c.messageTs.getTime() - last.at.getTime() > 86_400_000 || !(intent!.head || SAYS_WHAT_FOR.test(body))) return null;
  const [between] = await tx.select({ id: captures.id }).from(captures)
    .where(and(eq(captures.firmId, firmId), eq(captures.clientGroupId, c.clientGroupId), ne(captures.id, c.id), gte(captures.messageTs, last.at), sql`${captures.messageTs} <= ${c.messageTs.toISOString()}::timestamptz`)).limit(1);
  return between ? null : last.open[0];
}

/** The client's words go on the pending bank line itself: it keeps its own date, amount and bank, and no second entry is made. */
async function answerLine(tx: Tx, firmId: string, c: { id: string; clientId: string | null }, line: { id: string; txnAt: Date | null }, partyName: string | null, intent: CaptionIntent | null, said: ReturnType<typeof captionChecks> | null) {
  await attachProof(tx, { firmId, entryId: line.id, captureId: c.id, kind: 'text', fill: { partyName } });
  if (said) await explainEntry(tx, line.id, captionRaw(said).caption);
  // "280 paid" says nothing new: the line keeps waiting for what it was.
  if (intent && isInstruction({ ...intent, amounts: [] })) {
    await tx.insert(auditLog).values({ firmId, actorUserId: null, action: 'transaction.explained', entity: 'transaction', entityId: line.id, meta: { captureId: c.id, why: 'the client said what this bank line was' } });
  }
  await tx.update(transactions).set({ updatedAt: new Date() }).where(eq(transactions.id, line.id));
  await tx.update(captures).set({ status: 'extracted', error: null }).where(eq(captures.id, c.id));
}

/** The words of a message without its figures, for "is this the same answer again?". */
const wordsOnly = (s: string | null) => String(s ?? '').toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/).filter((w) => w && !/^(rs|inr|rupees)$/.test(w)).join(' ');

/** The same answer sent again, now with the amount: the bank line it already explained (within a day), or null. */
async function answeredBefore(tx: Tx, firmId: string, c: typeof captures.$inferSelect, amountPaise: number, body: string): Promise<{ id: string; txnAt: Date | null } | null> {
  const rows = await tx.select({ id: transactions.id, txnAt: transactions.txnAt, text: captures.textBody }).from(auditLog)
    .innerJoin(transactions, sql`${transactions.id}::text = ${auditLog.entityId}`)
    .innerJoin(captures, sql`${captures.id}::text = ${auditLog.meta}->>'captureId'`)
    .where(and(eq(auditLog.firmId, firmId), eq(auditLog.action, 'transaction.explained'), eq(auditLog.entity, 'transaction'), eq(transactions.clientId, c.clientId!), eq(transactions.source, 'statement'), eq(transactions.amountPaise, amountPaise),
      notInArray(transactions.reviewState, ['rejected', 'duplicate']), ne(captures.id, c.id), eq(captures.kind, 'text'), gte(captures.messageTs, new Date(c.messageTs.getTime() - 86_400_000))));
  // Only words that came without an amount: a full message sent twice may be a second payment, which a person decides.
  const same = rows.filter((r) => !/\d/.test(r.text ?? '') && wordsOnly(r.text) === wordsOnly(body));
  return same.length === 1 ? same[0]! : null;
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
    // An answer to the firm's question about a bank line, with no amount of its own.
    const asks = !opts.fromCaption && c.clientId ? await askedLines(tx, firmId, { clientId: c.clientId, clientGroupId: c.clientGroupId, messageTs: c.messageTs }) : [];
    const plain = asks.length && !e.isEntry && said && !said.flags.length ? await answeredWithoutAmount(tx, firmId, c, asks, intent, body) : null;
    if (plain) {
      await answerLine(tx, firmId, c, plain, intent?.party ?? null, intent, said);
      return { status: 'entry', action: 'attach', transactionId: plain.id, reviewState: 'attached', flags: [], at: plain.txnAt ?? undefined, clientId: c.clientId };
    }
    // "I have SBI 4821 and Kaveri 7736", "SBI balance 45,000", "cash in hand 8000": the client's own accounts and their
    // balances (sent before the regular screenshots start) — set on its accounts, never booked as a payment.
    // "Viji kitta irundhu balance 3700 vandhuchu cash" is money received, not the cash in hand.
    const setup = !opts.fromCaption && c.clientId && !intent?.english && !/^(paid|received|purchased|sold|sales|deposited|withdrew|repaid|drawings|capital)(?= )/.test(inEnglish(body)) && !/(?<![a-z])(ku|kku|ukku|kitta|kita) (cash|rs|\d)/i.test(body) ? readBankSetup(body) : null;
    if (setup) {
      const day = new Date(c.messageTs.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10);
      const r = await applyBankSetup(tx, { firmId, clientId: c.clientId!, captureId, day, lines: setup });
      if (r.done.length || r.unclear.length) {
        const note = [...r.unclear, ...r.done.map((d) => d[0]!.toUpperCase() + d.slice(1))].join('. ').slice(0, 1000);
        // Something only the client can answer (which bank?) shows as a message that needs a person; the rest is done.
        await tx.update(captures).set({ status: r.unclear.length ? 'failed' : 'not_entry', error: note }).where(eq(captures.id, captureId));
        logger.info({ firmId, captureId, clientId: c.clientId, done: r.done, unclear: r.unclear }, 'parse-text: bank accounts / balances message');
        // Books shows the new accounts' openings (a sync that finds nothing new changes nothing).
        if (r.done.length) await scheduleBooksSync(firmId, c.clientId, 'bank balances message');
        return r.unclear.length ? { status: 'skipped', reason: note } : { status: 'not_entry' };
      }
    }
    // "opening balance" is never a payment: when the bank or the amount cannot be told, that is what is asked for.
    if (!opts.fromCaption && c.clientId && saysOpeningBalance(body)) {
      const note = 'Opening balance not saved: write it with the bank and the amount, for example "opening balance HDFC 5000" or "opening balance cash 500".';
      await tx.update(captures).set({ status: 'failed', error: note }).where(eq(captures.id, captureId));
      return { status: 'skipped', reason: note };
    }
    // A message that plainly reports a payment but gives no amount ("office rent paid through bank") is not chat:
    // it is kept as an entry waiting for the amount (Review asks the client), never hidden.
    const reportsPayment = !opts.fromCaption && !e.isEntry && !!c.clientId && !!intent && !intent.statement && !intent.ambiguous && (!!intent.direction || intent.advance === true) && (!!intent.head || !!intent.party || intent.advance === true);
    if (reportsPayment) {
      const accountId = await accountOf(tx, firmId, c.clientId!, e, e.direction);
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
          extractionRaw: { text: e, ...captionRaw(said, intent?.english) },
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
    // A line the firm asked about needs no name: the question and the amount say which one it is.
    let maybeAsked: string[] = [];
    if (!again && !said?.flags.length && !plan.contra && !billKind && payMode !== 'cash') {
      const dated = e.txnAt.getTime() !== c.messageTs.getTime();
      const way = flags.includes('DIRECTION_GUESSED') ? null : direction;
      const quotedAsk = c.quotedMessageId ? asks.find((a) => a.sentMessageId === c.quotedMessageId) : null;
      const fits = [...new Map((quotedAsk ? [quotedAsk] : asks).flatMap((a) => a.open).map((l) => [l.id, l])).values()].filter((l) => l.amountPaise === e.amountPaise && (!way || l.direction === way)
        && (!dated || (!!l.txnAt && Math.abs(l.txnAt.getTime() - e.txnAt.getTime()) <= 1.5 * 86_400_000)));
      const named = await unexplainedLine(tx, firmId, c.clientId, { amountPaise: e.amountPaise, direction: way, at: e.txnAt, dated, words: body });
      // Someone the bank line does not name, or two such lines: a person decides.
      const line = named ?? (fits.length === 1 && (quotedAsk || !partyName) ? fits[0]! : null);
      if (line) {
        await answerLine(tx, firmId, c, line, partyName, intent, said);
        return { status: 'entry', action: 'attach', transactionId: line.id, reviewState: 'attached', flags: [], at: line.txnAt ?? e.txnAt, clientId: c.clientId };
      }
      const before = await answeredBefore(tx, firmId, c, e.amountPaise, body);
      if (before) {
        await attachProof(tx, { firmId, entryId: before.id, captureId, kind: 'text' });
        await tx.update(captures).set({ status: 'extracted', error: null }).where(eq(captures.id, captureId));
        return { status: 'entry', action: 'attach', transactionId: before.id, reviewState: 'attached', flags: [], at: before.txnAt ?? e.txnAt, clientId: c.clientId };
      }
      maybeAsked = fits.map((l) => l.id);
    }

    // Held for clarification, or no money moved (a journal, a move to the client's own cash): never merged meanwhile.
    const alone = !!said?.flags.length || plan.contra || billKind === 'journal' || flags.includes('PARTY_MISSING');
    const { decision } = again
      ? { decision: { action: 'ambiguous' as const, candidateIds: [again.id] } }
      : alone
        ? { decision: { action: 'new' as const } }
        : maybeAsked.length
          ? { decision: { action: 'ambiguous' as const, candidateIds: maybeAsked } }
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
    let extractionRaw: Record<string, unknown> = { text: e, ...captionRaw(said, intent?.english) };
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
        extractionRaw: { text: e, ...captionRaw(said, intent?.english), edited: true },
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
