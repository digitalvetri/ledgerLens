/**
 * Why a bank statement line is not matched yet (LedgerLens addition; not in AuditOS).
 *
 * Vouchers come from the client's proof (screenshots, bills); the bank statement verifies them. So an unmatched line is
 * one of:
 *  - bank_charge        the bank's own charge / fee / interest / GST on charges — the statement is its only proof, so a
 *                       voucher is made from the line (Auto-categorize offers these);
 *  - screenshot_waiting a screenshot of this payment is waiting in Screenshots (same UTR, or the same amount and
 *                       direction within 3 days) — post it from there and the line matches;
 *  - screenshot_in_review the client sent it, but it is not approved in Review yet — check it there first;
 *  - missing_proof      a real payment with no proof yet — ask the client for it.
 */
import { sql } from '@ledgerlens/db'
import type { CaptureItem } from './routes.captures'
import { currentCtx, rawTx } from './lib/prisma'

export type LineReason = 'bank_charge' | 'screenshot_waiting' | 'screenshot_in_review' | 'missing_proof'
export interface ReasonLine { id: string; date: string; description: string; ref_number: string | null; debit_paise: number; credit_paise: number }

const BANK_WORDS = /\b(charges?|chgs?|chrgs?|sms|fees?|maint(enance)?|min\.?\s?bal(ance)?|minimum balance|amc|interest|int\.?\s?(cr|pd|paid|credit)|cgst|sgst|igst|gst on|penal(ty)?|cheque book|chq book|stamp duty|tds on int)\b/i
const DAY = 86_400_000

export function isBankCharge(description: string): boolean {
  return BANK_WORDS.test(description)
}

export function reasonFor(line: ReasonLine, waiting: CaptureItem[]): { reason: LineReason; capture: { id: string; counterparty: string | null } | null } {
  const text = `${line.ref_number ?? ''} ${line.description}`
  const out = line.debit_paise > 0
  const amount = out ? line.debit_paise : line.credit_paise
  const byUtr = waiting.find((w) => w.utr && w.utr.length >= 6 && text.includes(w.utr))
  const byAmount = byUtr ? null : waiting.filter((w) =>
    w.amount_paise === amount && (w.direction === 'inflow') === !out && w.date &&
    Math.abs(Date.parse(w.date) - Date.parse(line.date)) <= 3 * DAY)
  const hit = byUtr ?? (byAmount && byAmount.length === 1 ? byAmount[0] : null)
  if (hit) return { reason: hit.state === 'in_review' ? 'screenshot_in_review' : 'screenshot_waiting', capture: { id: hit.id, counterparty: hit.counterparty } }
  if (isBankCharge(line.description)) return { reason: 'bank_charge', capture: null }
  return { reason: 'missing_proof', capture: null }
}

/** When proof was last asked for each line of this company (from the "Ask client" audit rows), line id → ISO time. */
export async function lastAsked(companyId: string): Promise<Map<string, string>> {
  const rows = (await rawTx().execute(sql`
    select l.line_id, max(a.created_at) as at
      from audit_log a, jsonb_array_elements_text(a.meta->'deLineIds') as l(line_id)
     where a.firm_id = ${currentCtx().firmId} and a.action = 'wa.ask_for_proof' and a.meta->>'companyId' = ${companyId}
     group by l.line_id`)) as unknown as { line_id: string; at: Date | string }[]
  return new Map(rows.map((r) => [r.line_id, new Date(r.at).toISOString()]))
}
