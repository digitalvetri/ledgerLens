/** Pairs the client's creditors / debtors list with the Books parties (Payables / Receivables). Pure: tested alone. */

export type ClientListState = 'agrees' | 'differs' | 'not_in_books' | 'not_on_list';
export interface ClientListRow {
  key: string;
  name: string;
  ledgerId: string | null;
  listPaise: number | null;
  booksPaise: number | null;
  /** amounts are signed: + owed, − an advance. list − Books (0 when they agree within ₹1) */
  diffPaise: number;
  state: ClientListState;
}

/** "M/s. Taj Steels Pvt Ltd" and "TAJ STEELS" are one party. */
export const partyKey = (s: string) =>
  s.toLowerCase().replace(/^m\/?s\.?\s+/, '').replace(/\b(pvt|private|ltd|limited|llp|co|company)\b\.?/g, '').replace(/[^a-z0-9]/g, '');

export function compareWithClientList(
  list: { name: string; paise: number }[],
  books: { ledger_id: string; ledger_name: string; total_paise: number }[],
): ClientListRow[] {
  const byKey = new Map(books.map((p) => [partyKey(p.ledger_name), p]));
  const used = new Set<string>();
  const out: ClientListRow[] = [];
  for (const r of list) {
    const k = partyKey(r.name);
    const b = byKey.get(k);
    if (b) used.add(b.ledger_id);
    const booksPaise = b ? b.total_paise : null;
    const diff = booksPaise == null ? r.paise : r.paise - booksPaise;
    out.push({
      key: `list-${k}-${out.length}`,
      name: b?.ledger_name ?? r.name,
      ledgerId: b?.ledger_id ?? null,
      listPaise: r.paise,
      booksPaise,
      diffPaise: Math.abs(diff) <= 100 ? 0 : diff,
      state: !b ? 'not_in_books' : Math.abs(diff) <= 100 ? 'agrees' : 'differs',
    });
  }
  for (const b of books) {
    if (used.has(b.ledger_id) || b.total_paise === 0) continue;
    out.push({ key: `books-${b.ledger_id}`, name: b.ledger_name, ledgerId: b.ledger_id, listPaise: null, booksPaise: b.total_paise, diffPaise: -b.total_paise, state: 'not_on_list' });
  }
  const order: Record<ClientListState, number> = { differs: 0, not_in_books: 1, not_on_list: 2, agrees: 3 };
  return out.sort((a, b) => order[a.state] - order[b.state] || a.name.localeCompare(b.name));
}
