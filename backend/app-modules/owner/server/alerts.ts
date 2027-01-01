import 'server-only';
import { and, bankStatements, captures, clientDocuments, count, deCompanies, eq, inArray, isNull, sql } from '@ledgerlens/db';
import { monthsWithoutStatement, monthStretches } from '@ledgerlens/core/statement-coverage';
import { kanakkuLost } from './kanakku';
import type { OwnerContext } from './owner';

export interface OwnerAlert { id: string; title: string; body: string; href: string }

/** User login · the bell: what waits for the user, each with the page where they settle it. `questions` is already counted by the page. */
export async function ownerAlerts(o: OwnerContext, questions: number): Promise<OwnerAlert[]> {
  const { locked, unread, covered } = await o.db(async (tx) => {
    const statements = await tx.select({ status: bankStatements.parseStatus, n: count() }).from(bankStatements)
      .where(and(eq(bankStatements.clientId, o.clientId), inArray(bankStatements.parseStatus, ['needs_password', 'failed']))).groupBy(bankStatements.parseStatus);
    const [docs] = await tx.select({ n: count() }).from(clientDocuments)
      .where(and(eq(clientDocuments.clientId, o.clientId), eq(clientDocuments.status, 'cant_read')));
    const [caps] = await tx.select({ n: count() }).from(captures)
      .where(and(eq(captures.clientId, o.clientId), eq(captures.status, 'failed')));
    const day = (edge: 'min' | 'max', col: typeof bankStatements.periodStart | typeof bankStatements.periodEnd) =>
      sql<string | null>`to_char(coalesce(${col}, (select ${sql.raw(edge)}(l.posted_at) from bank_lines l where l.statement_id = ${bankStatements.id})) at time zone 'Asia/Kolkata', 'YYYY-MM-DD')`;
    const covered = await tx.select({ begins: deCompanies.booksBeginFrom, from: day('min', bankStatements.periodStart), to: day('max', bankStatements.periodEnd) })
      .from(bankStatements)
      .innerJoin(deCompanies, and(eq(deCompanies.clientId, bankStatements.clientId), eq(deCompanies.space, 'auditos'), isNull(deCompanies.deletedAt)))
      .where(and(eq(bankStatements.clientId, o.clientId), eq(bankStatements.parseStatus, 'parsed')));
    const of = (s: string) => statements.find((r) => r.status === s)?.n ?? 0;
    return { locked: of('needs_password'), unread: of('failed') + (docs?.n ?? 0) + (caps?.n ?? 0), covered };
  });
  const months = covered.length ? monthsWithoutStatement(covered[0]!.begins, covered.flatMap((r) => (r.from && r.to ? [{ from: r.from, to: r.to }] : []))) : [];
  const out: OwnerAlert[] = [];
  if (questions) out.push({ id: 'questions', title: `${questions} question${questions === 1 ? ' needs' : 's need'} your answer`, body: 'Say who it was and what it was for', href: '/my/questions' });
  if (await kanakkuLost(o)) out.push({ id: 'kanakku', title: 'Kanakku is disconnected', body: 'Reconnect to get new data', href: '/my/settings' });
  if (locked) out.push({ id: 'locked', title: `${locked} bank statement${locked === 1 ? ' is' : 's are'} locked`, body: 'On Send, type a message: password, then the file’s password', href: '/my/send' });
  if (unread) out.push({ id: 'unread', title: `${unread} file${unread === 1 ? '' : 's'} could not be read`, body: 'Send a clearer copy, or a PDF, Excel or photo', href: '/my/send' });
  if (months.length) out.push({ id: 'months', title: 'Bank statements missing', body: `No statement for ${monthStretches(months)}`, href: '/my/send' });
  return out;
}
