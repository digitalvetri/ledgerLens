import 'server-only';
import { and, bankLines, bankStatements, clientDocuments, clients, eq, inArray, notInArray, sql, transactions } from '@ledgerlens/db';
import { explainedIn } from '@ledgerlens/server/bank-line-explained';
import type { FirmContext } from '../../shared/server/context';
import { findCompany, inBooks } from './autoBooks';
import { taxOverpaid } from './booksWarnings';
import { openingDifference } from './engine/balances';
import { whatIsMissing, type ClientMissing } from '../../clients/shared/missing';

const istDay = (d: Date) => new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 10);

/** Everything the client still has to send or say, from what is stored now. Reads only. Null when not in this firm. */
export async function loadMissing(c: Pick<FirmContext, 'firmId' | 'db'>, clientId: string): Promise<ClientMissing | null> {
  const d = await c.db(async (tx) => {
    const [cl] = await tx.select({ name: clients.name, issues: clients.issuesInvoices }).from(clients).where(and(eq(clients.firmId, c.firmId), eq(clients.id, clientId)));
    if (!cl) return null;
    const rows = await tx.select({
      id: transactions.id, source: transactions.source, kind: transactions.billKind, at: transactions.txnAt, paise: transactions.amountPaise, dir: transactions.direction, state: transactions.reviewState,
      party: sql<string | null>`coalesce(${transactions.partyName}, case when ${transactions.direction} = 'inflow' then ${transactions.payerName} else ${transactions.payeeName} end)`,
      narration: sql<string>`coalesce(${bankLines.narration}, ${transactions.narration}, '')`, lineId: transactions.bankLineId, mode: transactions.payMode, explained: explainedIn('transactions'),
    }).from(transactions).leftJoin(bankLines, eq(bankLines.id, transactions.bankLineId))
      .where(and(eq(transactions.firmId, c.firmId), eq(transactions.clientId, clientId), notInArray(transactions.reviewState, ['rejected', 'duplicate']), sql`${transactions.txnStatus} <> 'failed'`, sql`${transactions.amountPaise} > 0`, sql`${transactions.txnAt} is not null`));
    const [span] = await tx.select({ from: sql<string | null>`min(${bankLines.postedAt})`, to: sql<string | null>`max(${bankLines.postedAt})` }).from(bankLines).innerJoin(bankStatements, eq(bankStatements.id, bankLines.statementId))
      .where(and(eq(bankStatements.firmId, c.firmId), eq(bankStatements.clientId, clientId), eq(bankStatements.parseStatus, 'parsed')));
    const returns = await tx.select({ fileName: clientDocuments.fileName, result: clientDocuments.result }).from(clientDocuments)
      .where(and(eq(clientDocuments.firmId, c.firmId), eq(clientDocuments.clientId, clientId), inArray(clientDocuments.docType, ['gst_return', 'gst_2b'])));
    return { cl, rows, span, returns };
  });
  if (!d) return null;

  const isWaiting = (r: (typeof d.rows)[number]) => r.source === 'statement' && !r.explained;
  const dirOf = (x: string | null) => (x === 'inflow' ? 'in' : 'out') as 'in' | 'out';
  const isInvoice = (k: string | null): k is 'sale' | 'purchase' => k === 'sale' || k === 'purchase';
  // A bill and the bank line that paid it are two records of one payment: the bank line is the one counted.
  const inBank = new Set(d.rows.flatMap((r) => (r.source === 'statement' && r.lineId ? [r.lineId] : [])));
  const partyOn = new Map(d.rows.flatMap((r) => (r.source !== 'statement' && r.lineId && r.party ? [[r.lineId, r.party] as const] : [])));
  const isMoney = (r: (typeof d.rows)[number]) => r.source === 'statement' || !(r.lineId && inBank.has(r.lineId)) && (r.kind ? isInvoice(r.kind) && (!!r.lineId || (!!r.mode && r.mode !== 'unknown')) : true);
  const noSalesInvoices = d.cl.issues === false;
  const missing = whatIsMissing({
    clientName: d.cl.name,
    noSalesInvoices,
    lines: d.rows.filter(isWaiting).map((r) => ({ id: r.id, day: istDay(r.at!), dir: dirOf(r.dir), paise: r.paise!, narration: r.narration })),
    bills: d.rows.filter((r) => isInvoice(r.kind)).map((r) => ({ kind: r.kind as 'sale' | 'purchase', party: r.party, paise: r.paise!, day: istDay(r.at!) })),
    settled: d.rows.filter((r) => !isWaiting(r) && isMoney(r)).map((r) => ({ party: r.party ?? partyOn.get(r.lineId ?? '') ?? null, dir: dirOf(r.dir), paise: r.paise!, narration: r.source === 'statement' ? r.narration : undefined })),
    bankFrom: d.span?.from ? istDay(new Date(d.span.from)) : null,
    bankTo: d.span?.to ? istDay(new Date(d.span.to)) : null,
  });

  const co = await findCompany(c.firmId, clientId);
  const books = co ? await inBooks(c.firmId, async () => ({ gap: await openingDifference(co.id), over: await taxOverpaid(co.id) })) : { gap: 0, over: [] };
  const gst = d.returns.flatMap((r) => {
    const x = r.result as { recon?: { mismatched?: string[]; missing?: string[] }; note?: string } | null;
    const rcm = /[^·]*reverse-charge bill may not be in the Ledger yet/i.exec(x?.note ?? '')?.[0].trim();
    const items = [...(x?.recon?.mismatched ?? []), ...(x?.recon?.missing ?? []), ...(rcm ? [rcm] : [])];
    return items.length ? [{ fileName: r.fileName, items }] : [];
  });
  return { missing, noSalesInvoices, companyId: co?.id ?? null, openingGapPaise: books.gap, taxOver: books.over, gst };
}
