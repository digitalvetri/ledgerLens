import 'server-only';
import type { FirmContext } from '../../shared/server/context';
import { latestDataHint, loadBooksHome, type BooksOpts } from './books';

/** Company list for Ledger and Bookkeeping, plus the empty-period hint. `ledger`: see BooksOpts. */
export async function loadCompanyList(c: FirmContext, range: { from: string; to: string }, opts: BooksOpts = {}) {
  return c.db(async (tx) => {
    const rows = await loadBooksHome(tx, c.firmId, range, opts);
    const empty = rows.length > 0 && rows.every((r) => r.entries === 0);
    const hint = empty ? await latestDataHint(tx, c.firmId, range, opts) : null;
    return { rows, hint };
  });
}
