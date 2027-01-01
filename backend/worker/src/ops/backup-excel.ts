/**
 * "View in Excel" on the admin System page: one backup, as it was on its day, in a readable workbook.
 * The backup is opened in a spare database that is dropped again, so the live data is never touched.
 * Passwords, keys and tokens are never selected.
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ExcelJS from 'exceljs';
import { backupConfig, downloadBackup, redact, saveExcelCopy, withRestoredBackup } from '@ledgerlens/db/backup';
import { logger } from '@ledgerlens/server';

type Kind = 'text' | 'money' | 'date';
interface Sheet { name: string; columns: [title: string, width: number, kind?: Kind][]; query: string }

const day = (c: string) => `to_char(${c} at time zone 'Asia/Kolkata', 'YYYY-MM-DD')`;
/** to_jsonb()->> reads a column that older backups may not have yet. Columns come back in the order of `columns`. Dates as YYYY-MM-DD text, money in paise. */
export const SHEETS: Sheet[] = [
  {
    name: 'Accounts',
    columns: [['Business', 28], ['Login type', 12], ['Person', 24], ['Email', 32], ['Role', 12], ['Created', 13, 'date']],
    query: `select f.name, case when to_jsonb(f)->>'kind' = 'user' then 'User' else 'Company' end, u.name, u.email, m.role::text, ${day('f.created_at')}
      from firms f left join memberships m on m.firm_id = f.id and m.status = 'active' left join "user" u on u.id = m.user_id order by f.name, f.id, u.email`,
  },
  {
    name: 'Clients',
    columns: [['Business', 28], ['Client', 28], ['Company name', 28], ['Contact', 22], ['Phone', 16], ['Email', 28], ['GSTIN', 18], ['Added', 13, 'date'], ['Archived', 13, 'date']],
    query: `select f.name, c.name, c.company_name, c.contact_name, c.phone, c.email, c.gstin, ${day('c.created_at')}, ${day('c.archived_at')}
      from clients c join firms f on f.id = c.firm_id order by f.name, f.id, c.name, c.id`,
  },
  {
    name: 'Entries',
    columns: [['Business', 24], ['Client', 24], ['Date', 13, 'date'], ['Money', 10], ['Amount', 15, 'money'], ['Party', 26], ['Paid by', 24], ['Paid to', 24], ['Category', 18], ['Paid with', 14], ['Bill no.', 16], ['UTR', 16], ['Remarks', 36], ['Status', 14]],
    query: `select f.name, c.name, ${day('t.txn_at')}, case t.direction when 'inflow' then 'In' when 'outflow' then 'Out' else '' end, t.amount_paise, t.party_name, t.payer_name, t.payee_name, t.category,
        replace(nullif(t.pay_mode::text, 'unknown'), '_', ' '), t.bill_no, trim(t.utr), coalesce(t.narration, t.remarks),
        case t.review_state when 'needs_review' then 'In Review' when 'rejected' then 'Rejected' when 'duplicate' then 'Duplicate' else 'In the books' end
      from transactions t join firms f on f.id = t.firm_id left join clients c on c.id = t.client_id order by f.name, f.id, c.name, t.txn_at, t.id`,
  },
  {
    name: 'Vouchers',
    columns: [['Business', 24], ['Books company', 26], ['Date', 13, 'date'], ['Type', 12], ['Voucher no.', 16], ['Reference', 16], ['Debit', 34], ['Credit', 34], ['Amount', 15, 'money'], ['Narration', 40], ['Status', 12]],
    query: `select f.name, k.name, v.date, initcap(replace(v.voucher_type_code, '_', ' ')), v.voucher_number, v.reference_number, e.dr, e.cr, v.total_debit_paise, v.narration,
        case when v.deleted_at is not null then 'Deleted' else initcap(v.status) end
      from de_vouchers v join firms f on f.id = v.firm_id join de_companies k on k.id = v.company_id
      left join (select x.voucher_id, string_agg(l.name, ', ' order by x.position) filter (where x.entry_type = 'dr') as dr, string_agg(l.name, ', ' order by x.position) filter (where x.entry_type = 'cr') as cr
        from de_voucher_entries x join de_ledgers l on l.id = x.ledger_id group by x.voucher_id) e on e.voucher_id = v.id
      order by f.name, f.id, k.name, v.date, v.id`,
  },
  {
    name: 'Bank statement lines',
    columns: [['Business', 24], ['Client', 24], ['Bank', 24], ['Date', 13, 'date'], ['Narration', 50], ['Reference', 20], ['Money out', 15, 'money'], ['Money in', 15, 'money'], ['Balance', 16, 'money'], ['Matched', 12]],
    query: `select f.name, c.name, concat_ws(' ', coalesce(a.nickname, a.bank_name, s.bank_name), a.last4), ${day('b.posted_at')}, b.narration, b.ref_no, nullif(b.debit_paise, 0), nullif(b.credit_paise, 0), b.balance_paise,
        case when b.match_state::text = 'matched' then 'Yes' else 'No' end
      from bank_lines b join firms f on f.id = b.firm_id join bank_statements s on s.id = b.statement_id left join clients c on c.id = s.client_id left join bank_accounts a on a.id = b.bank_account_id
      order by f.name, f.id, c.name, b.posted_at, b.id`,
  },
];
const MAX_ROWS = 1_048_575; // Excel's own limit, less the heading row

const value = (v: unknown, kind: Kind = 'text') => {
  if (v === null || v === undefined || v === '') return null;
  if (kind === 'money') return Number(v) / 100;
  if (kind === 'date') return /^\d{4}-\d\d-\d\d$/.test(String(v)) ? new Date(`${String(v)}T00:00:00Z`) : String(v);
  return String(v).replace(/(?![\t\n\r])\p{Cc}/gu, '').slice(0, 32_000);
};

/** Writes every sheet of an opened backup to one file; returns the number of rows per sheet. */
export async function writeWorkbook(sql: Parameters<Parameters<typeof withRestoredBackup>[2]>[0], filename: string): Promise<Record<string, number>> {
  const book = new ExcelJS.stream.xlsx.WorkbookWriter({ filename, useStyles: true });
  const counts: Record<string, number> = {};
  for (const s of SHEETS) {
    const open = (n: number) => {
      const ws = book.addWorksheet(n === 1 ? s.name : `${s.name} ${n}`, { views: [{ state: 'frozen', ySplit: 1 }] });
      ws.columns = s.columns.map(([header, width, kind]) => ({ header, width, style: kind === 'money' ? { numFmt: '#,##,##0.00' } : kind === 'date' ? { numFmt: 'dd-mm-yyyy' } : {} }));
      ws.getRow(1).font = { bold: true };
      ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: s.columns.length } };
      return ws;
    };
    let part = 1;
    let ws = open(part);
    let n = 0;
    for await (const rows of sql.unsafe(s.query).values().cursor(2000) as AsyncIterable<unknown[][]>) {
      for (const r of rows) {
        if (n > 0 && n % MAX_ROWS === 0) {
          ws.commit();
          ws = open(++part);
        }
        ws.addRow(r.map((v, i) => value(v, s.columns[i]?.[2]))).commit();
        n++;
      }
    }
    ws.commit();
    counts[s.name] = n;
  }
  await book.commit();
  return counts;
}

export async function backupExcelJob(name: string) {
  const adminUrl = process.env.DATABASE_ADMIN_URL;
  if (!adminUrl) throw new Error('DATABASE_ADMIN_URL is not set');
  const cfg = backupConfig();
  const t0 = Date.now();
  const dir = await mkdtemp(join(tmpdir(), 'll-excel-'));
  try {
    const file = join(dir, 'backup.xlsx');
    const rows = await withRestoredBackup(adminUrl, await downloadBackup(cfg.prefix + name, cfg), (sql) => writeWorkbook(sql, file));
    await saveExcelCopy(name, await readFile(file), cfg);
    logger.info({ name, rows, ms: Date.now() - t0 }, 'backup opened in Excel');
    return { rows };
  } catch (e) {
    // eslint-disable-next-line preserve-caught-error -- the original could carry the database address; only the redacted words go on
    throw new Error(redact((e as Error).message));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
