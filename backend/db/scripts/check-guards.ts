/**
 * READ-ONLY pre-deploy check for migrations 0034 / 0035 (run against the production database BEFORE deploying):
 * lists every record that would stop the new unique guards — the same invoice entered more than once, a bank line held
 * by two live entries, a bank line fed twice into Books statement lines. Changes nothing (read-only transaction).
 * Works before or after 0034 (the invoice identity is worked out here the same way the migration's function does).
 *
 *   DATABASE_ADMIN_URL=postgres://… pnpm --filter @ledgerlens/db check:guards
 *
 * Exit code 0 = nothing in the way; 1 = conflicts listed (resolve them in the app — mark the extra entry Duplicate /
 * Rejected in Review, or delete the extra Books statement line — then run this again).
 */
import postgres from 'postgres';

const url = process.env.DATABASE_ADMIN_URL;
if (!url) throw new Error('DATABASE_ADMIN_URL is required');
const sql = postgres(url, { max: 1 });

const INVOICE_KEY = `CASE
    WHEN t.source::text <> 'bill' OR t.amount_paise IS NULL OR t.txn_at IS NULL
      OR nullif(regexp_replace(regexp_replace(upper(coalesce(t.bill_no, '')), '[^A-Z0-9]', '', 'g'), '^0+', ''), '') IS NULL THEN NULL
    ELSE concat_ws('|', coalesce(t.bill_kind, 'expense'),
      coalesce(nullif(upper(trim(coalesce(t.bill_tax->>'partyGstin', ''))), ''), regexp_replace(upper(coalesce(t.party_name, '')), '[^A-Z0-9]', '', 'g')),
      regexp_replace(regexp_replace(upper(t.bill_no), '[^A-Z0-9]', '', 'g'), '^0+', ''), t.amount_paise::text,
      extract(year from (t.txn_at AT TIME ZONE 'Asia/Kolkata') - interval '3 months')::int::text) END`;

async function main() {
  let conflicts = 0;
  await sql.begin('read only', async (tx) => {
    const inv = await tx.unsafe(`
      SELECT f.name AS firm, c.name AS client, k.key, k.ids, k.states
      FROM (SELECT t.firm_id, t.client_id, ${INVOICE_KEY} AS key, array_agg(t.id ORDER BY t.created_at) AS ids, array_agg(t.review_state::text ORDER BY t.created_at) AS states
            FROM transactions t WHERE t.review_state NOT IN ('duplicate', 'rejected') GROUP BY 1, 2, 3) k
      JOIN firms f ON f.id = k.firm_id JOIN clients c ON c.id = k.client_id
      WHERE k.key IS NOT NULL AND cardinality(k.ids) > 1 ORDER BY 1, 2`);
    const bank = await tx.unsafe(`
      SELECT f.name AS firm, t.bank_line_id, array_agg(t.id ORDER BY t.created_at) AS ids, array_agg(t.source::text ORDER BY t.created_at) AS sources
      FROM transactions t JOIN firms f ON f.id = t.firm_id
      WHERE t.bank_line_id IS NOT NULL AND t.review_state NOT IN ('rejected', 'duplicate')
        AND coalesce(t.bill_kind, '') NOT IN ('sale', 'purchase', 'sale_return', 'purchase_return')
      GROUP BY 1, 2 HAVING count(*) > 1 ORDER BY 1`);
    const lines = await tx.unsafe(`
      SELECT company_id, import_batch, array_agg(id ORDER BY created_at) AS ids
      FROM de_bank_statement_lines WHERE import_batch LIKE 'bl:%' AND deleted_at IS NULL
      GROUP BY 1, 2 HAVING count(*) > 1`);
    const big = await tx.unsafe(`SELECT count(*)::int AS bills FROM transactions WHERE source = 'bill'`);
    for (const r of inv) console.log(`INVOICE   ${r.firm} / ${r.client}  ${r.key}\n          entries ${r.ids.join(', ')} (${r.states.join(', ')})`);
    for (const r of bank) console.log(`BANK LINE ${r.firm}  line ${r.bank_line_id}\n          entries ${r.ids.join(', ')} (${r.sources.join(', ')})`);
    for (const r of lines) console.log(`BOOKS LINE company ${r.company_id} ${r.import_batch}\n          statement lines ${r.ids.join(', ')}`);
    conflicts = inv.length + bank.length + lines.length;
    console.log(`\n${inv.length} invoice, ${bank.length} bank-line, ${lines.length} Books statement-line conflict(s). Bills to key in 0034: ${big[0]!.bills}.`);
  });
  await sql.end();
  process.exit(conflicts ? 1 : 0);
}
void main();
