/**
 * Ledger page → Books import. The Ledger page's "Copy to Books" leaves the ledgers and vouchers files here and opens
 * Books; the import page takes them (once) into its Ledgers and Vouchers boxes. Older than 30 minutes = ignored.
 */
export const BOOKS_HANDOFF_KEY = 'll.books-import-handoff';
const MAX_AGE_MS = 30 * 60_000;

export interface BooksHandoff {
  clientId: string;
  clientName: string;
  ledgers: string;
  vouchers: string;
  at: number;
}

export function peekHandoff(): BooksHandoff | null {
  try {
    const h = JSON.parse(localStorage.getItem(BOOKS_HANDOFF_KEY) ?? 'null') as BooksHandoff | null;
    if (!h || typeof h.ledgers !== 'string' || typeof h.vouchers !== 'string' || Date.now() - h.at > MAX_AGE_MS) return null;
    return h;
  } catch {
    return null;
  }
}

export function takeHandoff(): BooksHandoff | null {
  const h = peekHandoff();
  try { localStorage.removeItem(BOOKS_HANDOFF_KEY); } catch { /* blocked storage: nothing to remove */ }
  return h;
}
