/** Pure helpers for marking a bank ledger's opening balance from an uploaded statement (no database). */

export type StatementRow = { date: string; debitPaise?: number; creditPaise?: number; balancePaise?: number | null }
export type OpeningResult =
  | { status: 'set'; opening_paise: number; opening_type: 'dr' | 'cr'; statement_opening_paise: number; as_of: string; previous_paise: number; previous_type: 'dr' | 'cr' }
  | { status: 'unchanged'; statement_opening_paise: number; as_of: string }
  | { status: 'skipped'; reason: string }

/**
 * The bank's balance just before the statement's first transaction: first row's running balance, less what that row
 * moved. Rows may come newest-first; they are put oldest-first by date (file order kept within a day).
 */
export function statementOpeningPaise(rows: StatementRow[]): { paise: number; date: string } | null {
  if (!rows.length) return null
  const ordered = rows[0]!.date > rows[rows.length - 1]!.date ? [...rows].reverse() : rows
  const first = ordered.map((r, i) => ({ r, i })).sort((a, b) => (a.r.date < b.r.date ? -1 : a.r.date > b.r.date ? 1 : a.i - b.i))[0]!.r
  if (first.balancePaise === null || first.balancePaise === undefined) return null
  return { paise: first.balancePaise - (first.creditPaise ?? 0) + (first.debitPaise ?? 0), date: first.date }
}
