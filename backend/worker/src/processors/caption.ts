/**
 * Caption first: the WhatsApp caption (or a plain text message) is read BEFORE its attachment, and the reading is
 * stored on the capture (captures.caption_intent) so every later step — the AI read of the file, the Documents reader,
 * the accounting — and every retry uses the same reading. Rules only (core/caption.ts); no AI.
 */
import { interpretCaption, isInstruction, storedIntent, type CaptionCompany, type CaptionIntent, type CaptionOutcome } from '@ledgerlens/core/caption';
import { parseTextEntry } from '@ledgerlens/core';
import { readTypedText } from './text-reader';
import { homeBankId } from '@ledgerlens/server';
import { theyGave } from '@ledgerlens/core/tanglish';
import { and, bankAccounts, captures, clients, deCompanies, desc, eq, firms, gte, inArray, isNull, lte, ne, withFirm } from '@ledgerlens/db';

type Capture = Pick<typeof captures.$inferSelect, 'id' | 'clientId' | 'kind' | 'caption' | 'textBody' | 'captionIntent'>;

/** The firm's clients and their Books companies; the capture's own client is `own`. */
export async function captionCompanies(firmId: string, clientId: string | null): Promise<CaptionCompany[]> {
  return withFirm(firmId, async (tx) => {
    const cs = await tx.select({ id: clients.id, name: clients.name }).from(clients).where(and(eq(clients.firmId, firmId), isNull(clients.archivedAt)));
    const cos = await tx.select({ clientId: deCompanies.clientId, name: deCompanies.name }).from(deCompanies).where(and(eq(deCompanies.firmId, firmId), isNull(deCompanies.deletedAt)));
    return [
      ...cs.map((c) => ({ name: c.name, own: c.id === clientId })),
      ...cos.filter((c) => c.clientId).map((c) => ({ name: c.name, own: c.clientId === clientId })),
    ];
  });
}

/** The caption text of a capture: the caption of an attachment, or the body of a text message. */
export const captionText = (c: Pick<Capture, 'kind' | 'caption' | 'textBody'>) => (c.kind === 'text' ? c.textBody : c.caption)?.trim() || null;

/**
 * Reads the capture's caption once and stores the reading; a stored reading is reused as is. Null when the message
 * has no caption.
 */
export async function readCaption(firmId: string, c: Capture): Promise<CaptionIntent | null> {
  const have = storedIntent(c.captionIntent);
  if (have) return have;
  const text = captionText(c);
  if (!text) return null;
  const accounts = c.clientId ? await withFirm(firmId, (tx) => tx.select({ id: bankAccounts.id, bankName: bankAccounts.bankName, last4: bankAccounts.last4, calledAs: bankAccounts.calledAs, accountType: bankAccounts.accountType }).from(bankAccounts).where(and(eq(bankAccounts.firmId, firmId), eq(bankAccounts.clientId, c.clientId!), eq(bankAccounts.kind, 'bank'), isNull(bankAccounts.archivedAt)))) : [];
  const companies = await captionCompanies(firmId, c.clientId);
  // "Suresh gave 6000 cash", typed: money from Suresh. With a photo, the photo says which way it went.
  const gave = c.kind === 'text' ? theyGave(text, companies.find((x) => x.own)?.name) : null;
  // A typed message is read by the AI when the firm has a key; without one, or when it cannot answer, by the rules alone.
  const ai = c.kind === 'text' ? await readTypedText(firmId, text, c.id) : null;
  const say = ai ? ('say' in ai ? ai.say : `not yet paid: ${text}`) : gave;
  // A typed message that names no bank is about the bank whose opening balance was told (see homeBankId).
  const homeBank = c.kind === 'text' && !!(await withFirm(firmId, (tx) => homeBankId(tx, firmId, c.clientId)));
  const read = interpretCaption(say ?? text, companies, accounts, { homeBank, typed: c.kind === 'text' });
  const intent = read && say ? { ...read, text: text.slice(0, 500), readAs: say, ...(ai && 'say' in ai ? { english: say } : {}) } : read;
  if (intent) {
    await withFirm(firmId, (tx) => tx.update(captures).set({ captionIntent: intent as unknown as Record<string, unknown> }).where(and(eq(captures.id, c.id), isNull(captures.captionIntent))));
  }
  return intent;
}

/** The caption's reading as kept on the entry (extraction_raw.caption): the Books head rule reads its purpose. */
export function captionRaw(said: CaptionOutcome | null, english?: string | null): { caption?: { english?: string; text: string; purpose: string | null; head: CaptionIntent['head']; flags: string[]; project?: string | null; names?: string[]; acct?: CaptionIntent['acct'] } } {
  return said ? { caption: { ...(english ? { english } : {}), text: said.caption, purpose: said.purpose, head: said.head, flags: said.flags, ...(said.project ? { project: said.project } : {}), ...(said.names?.length ? { names: said.names } : {}), ...(said.acct ? { acct: said.acct } : {}) } } : {};
}

/** Messages of one sender further apart than this are not one batch. */
const BATCH_GAP_MS = 10 * 60_000;

type FullCapture = typeof captures.$inferSelect;

/**
 * A file sent without a caption, after a text message that introduces it ("Anna Nagar site bills", then the photos):
 * that text becomes its caption. Only the same sender in the same group counts, and only an unbroken run — every
 * message within 10 minutes of the next, nothing in between but more uncaptioned files of that sender (or a bare
 * "ok"). A file with its own caption, a text that is itself a payment (it has an amount), or a gap ends the run, so
 * captions never cross into unrelated files or other people's messages. Two introducing texts in a row with no file
 * between them: it cannot be told which is meant — the file is held for the client to say (none is picked).
 * Mutates and stores `c`; a file that already has a caption (its own, or linked before) is left as it is.
 */
export async function linkIntroCaption(firmId: string, c: FullCapture): Promise<void> {
  if (c.kind === 'text' || captionText(c) || c.captionSource || !c.clientGroupId) return;
  const sender = c.senderJid ?? c.senderPhone;
  if (!sender) return;
  const since = new Date(c.messageTs.getTime() - 6 * BATCH_GAP_MS);
  const { rows, rules, tz } = await withFirm(firmId, async (tx) => {
    const [f] = await tx.select({ settings: firms.settings }).from(firms).where(eq(firms.id, firmId));
    const rows = await tx.select().from(captures)
      .where(and(eq(captures.firmId, firmId), eq(captures.clientGroupId, c.clientGroupId!), ne(captures.id, c.id),
        c.senderJid ? eq(captures.senderJid, c.senderJid) : eq(captures.senderPhone, c.senderPhone!),
        gte(captures.messageTs, since), lte(captures.messageTs, c.messageTs)))
      .orderBy(desc(captures.messageTs), desc(captures.createdAt)).limit(60);
    return { rows, rules: f?.settings.text_rules, tz: f?.settings.timezone ?? 'Asia/Kolkata' };
  });
  // Messages sent at the same second as this one count as before it only if they arrived first.
  const before = rows.filter((m) => m.messageTs < c.messageTs || m.createdAt < c.createdAt);
  let link: { from?: string; ambiguous?: string[] } | null = null;
  const texts: FullCapture[] = [];
  let prev = c.messageTs.getTime();
  const companies = await captionCompanies(firmId, c.clientId);
  for (const m of before) {
    if (prev - m.messageTs.getTime() > BATCH_GAP_MS) break;
    if (m.kind === 'text') {
      const body = m.textBody ?? '';
      const entry = parseTextEntry(body, m.messageTs, rules, tz);
      if (entry.isEntry && entry.amountPaise != null) break; // a payment of its own, not an introduction
      if (isInstruction(interpretCaption(body, companies))) texts.push(m);
      else if (texts.length) break; // "ok" before the introduction: the run ends there
      prev = m.messageTs.getTime();
      continue;
    }
    if (texts.length) break; // the introduction found; the file before it belongs to something else
    // An earlier file of the same run already worked this out: the same answer.
    if (m.captionSource) { link = m.captionSource; break; }
    if (captionText(m)) break; // a file with its own caption ends the run
    prev = m.messageTs.getTime();
  }
  if (!link && texts.length === 1) link = { from: texts[0]!.id };
  else if (!link && texts.length > 1) link = { ambiguous: texts.map((t) => t.id) };
  if (!link) return;

  let caption: string | null = null;
  let intent: CaptionIntent;
  if (link.from) {
    const src = link.from === texts[0]?.id ? texts[0]! : (await withFirm(firmId, (tx) => tx.select().from(captures).where(eq(captures.id, link!.from!))))[0];
    caption = src?.textBody?.trim() || null;
    if (!caption) return;
    intent = interpretCaption(caption, companies)!;
  } else {
    const all = texts.length ? texts : await withFirm(firmId, (tx) => tx.select().from(captures).where(inArray(captures.id, link!.ambiguous!)));
    intent = { v: 2, text: all.map((t) => t.textBody ?? '').join(' | ').slice(0, 500), amounts: [], amountPaise: null, company: null, otherCompany: null, party: null, direction: null, head: null, purpose: null, reference: null, statement: false, ambiguous: true };
  }
  await withFirm(firmId, (tx) => tx.update(captures)
    .set({ caption, captionSource: link, captionIntent: intent as unknown as Record<string, unknown> })
    .where(and(eq(captures.id, c.id), isNull(captures.captionSource))));
  c.caption = caption;
  c.captionSource = link;
  c.captionIntent = intent as unknown as Record<string, unknown>;
}

/** The caption a Documents file came with on WhatsApp (its capture), read first like any caption; null when none. */
export async function captionOfDocument(firmId: string, doc: { captureId: string | null; clientId?: string | null; description?: string | null }): Promise<{ caption: string; intent: CaptionIntent } | null> {
  // What the person uploading wrote about the file comes first: the intended purpose, read by the same rules.
  const described = doc.description?.replace(/\s+/g, ' ').trim();
  if (described) {
    const intent = interpretCaption(described, await captionCompanies(firmId, doc.clientId ?? null));
    if (intent) return { caption: described, intent };
  }
  if (!doc.captureId) return null;
  const [c] = await withFirm(firmId, (tx) => tx.select().from(captures).where(eq(captures.id, doc.captureId!)));
  if (!c) return null;
  const intent = await readCaption(firmId, c);
  const caption = captionText(c);
  // Several earlier messages could describe it: no caption text is given (none is picked), the hold goes with it.
  if (intent?.ambiguous) return { caption: '', intent };
  return intent && caption ? { caption, intent } : null;
}
