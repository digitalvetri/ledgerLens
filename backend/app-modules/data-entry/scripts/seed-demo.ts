/**
 * pnpm --filter @ledgerlens/modules seed:data-entry
 *
 * Data entry demo company for the demo login (DEMO_EMAIL, default demo@ledgerlens.test, same as seed:demo):
 * a Data entry company "Lens", linked to that firm's client "Lens" (DEMO_CLIENT to use another), with FY 2026-27
 * sample books — opening balances, monthly GST sales and purchases, receipts and payments against bills, expenses,
 * an inter-state (IGST) sale, a credit note and a November bank statement, partly matched. Every other active client
 * of the firm also gets its own empty Data entry company (one company per client, as in AuditOS).
 *
 * Every entry goes through the real Data entry API path (lib/dispatch.ts, the posting engine, RLS, audit log), as
 * the firm's owner. Party names are made up. Already there → nothing happens; DEMO_RESET=1 rebuilds only this
 * Data entry company (the client and everything else in the firm are left alone).
 */
import { and, appDb, clients, closeAppDb, DATA_ENTRY_TABLES, deCompanies, eq, isNull, sql, user, withFirm, type Tx } from '@ledgerlens/db';
import type { Role } from '../../shared/server/rbac';
import { knownError, PREFIX, runRoutes, toReq } from '../server/lib/dispatch';

const DEMO_EMAIL = process.env.DEMO_EMAIL ?? 'demo@ledgerlens.test';
const DEMO_CLIENT = process.env.DEMO_CLIENT ?? 'Lens';
const COMPANY = DEMO_CLIENT;

type Body = Record<string, unknown>;

async function main() {
  const db = appDb();
  const [u] = await db.select({ id: user.id }).from(user).where(eq(user.email, DEMO_EMAIL));
  if (!u) throw new Error(`No user ${DEMO_EMAIL} — run seed:demo first (or set DEMO_EMAIL).`);
  // The firm the demo user owns (their first owner membership), via the owner connection: memberships are RLS-scoped.
  const rows = (await db.execute(sql`select firm_id, role from ll_user_memberships(${u.id}) where role = 'owner'`)) as unknown as { firm_id: string; role: Role }[];
  const firmId = rows[0]?.firm_id;
  if (!firmId) throw new Error(`${DEMO_EMAIL} owns no firm.`);
  const inFirm = <T,>(fn: (tx: Tx) => Promise<T>) => withFirm(firmId, fn, { userId: u.id });

  const [client] = await inFirm((tx) =>
    tx.select({ id: clients.id }).from(clients).where(and(eq(clients.firmId, firmId), eq(clients.name, DEMO_CLIENT), isNull(clients.archivedAt))).orderBy(sql`${clients.createdAt} desc`).limit(1),
  );
  if (!client) throw new Error(`No active client "${DEMO_CLIENT}" in ${DEMO_EMAIL}'s firm.`);

  const session = { userId: u.id, firmId, role: 'owner' as Role, impersonating: false };
  async function api(method: string, path: string, body?: Body): Promise<any> { // eslint-disable-line @typescript-eslint/no-explicit-any
    const request = new Request(`http://seed.local${PREFIX}${path}`, {
      method,
      headers: body ? { 'content-type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    let res: Response;
    try {
      const req = await toReq(request, session, null);
      res = req instanceof Response ? req : await inFirm((tx) => runRoutes(tx, req));
    } catch (e) {
      res = knownError(e) ?? (() => { throw e; })();
    }
    const j = (await res.json().catch(() => ({}))) as { data?: unknown; error?: { message: string } };
    if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${j.error?.message ?? ''}`);
    return j.data;
  }

  const existing = await inFirm((tx) => tx.select({ id: deCompanies.id }).from(deCompanies).where(and(eq(deCompanies.firmId, firmId), eq(deCompanies.name, COMPANY))));
  if (existing.length) {
    if (process.env.DEMO_RESET !== '1') {
      console.log(`Data entry company "${COMPANY}" already exists — run with DEMO_RESET=1 to rebuild it.`);
      await companiesForClients();
      return;
    }
    for (const { id } of existing) {
      // Children before parents: a table still referenced by another is retried on the next pass (savepoint each try).
      await inFirm(async (tx) => {
        let left: string[] = DATA_ENTRY_TABLES.filter((t) => t !== 'de_companies').reverse();
        for (let pass = 0; left.length && pass < left.length + 1; pass++) {
          const next: string[] = [];
          for (const t of left) {
            try {
              await tx.transaction((sp) => sp.execute(sql`delete from ${sql.identifier(t)} where company_id = ${id}`));
            } catch {
              next.push(t);
            }
          }
          left = next;
        }
        if (left.length) throw new Error(`could not clear ${left.join(', ')}`);
        await tx.delete(deCompanies).where(eq(deCompanies.id, id));
      });
    }
    console.log(`previous Data entry company "${COMPANY}" removed`);
  }

  /**
   * Every other active client gets its own (empty) Data entry company, as AuditOS has one company per client
   * (Manage companies → Create, pick the client). Books from 1 April 2026, nothing posted. A client that already
   * has a company linked is left alone, so running this again adds only new clients.
   */
  async function companiesForClients() {
    const all = await inFirm((tx) =>
      tx.select({ id: clients.id, name: clients.name }).from(clients).where(and(eq(clients.firmId, firmId), isNull(clients.archivedAt))).orderBy(clients.name),
    );
    const linked = new Set(
      (await inFirm((tx) => tx.select({ clientId: deCompanies.clientId }).from(deCompanies).where(eq(deCompanies.firmId, firmId)))).map((r) => r.clientId),
    );
    let made = 0;
    for (const c of all) {
      if (linked.has(c.id)) continue;
      await api('POST', '/companies', { name: c.name, books_begin_from: '2026-04-01', client_id: c.id });
      linked.add(c.id);
      made++;
    }
    console.log(`companies for clients: ${made} created, ${all.length - made} already had one`);
  }

  // ── Company (seeds its 17 groups, FY 2026-27, voucher types, GST and Sales/Purchases ledgers)
  const co = await api('POST', '/companies', { name: COMPANY, state: 'Tamil Nadu', books_begin_from: '2026-04-01', client_id: client.id });
  const C = `/companies/${co.id}`;
  // The demo company is the first card on the Data entry home (cards are listed oldest first), even after a reset.
  await inFirm((tx) => tx.execute(sql`update de_companies set created_at = coalesce((select min(created_at) from de_companies where firm_id = ${firmId} and id <> ${co.id}), now()) - interval '1 second' where id = ${co.id}`));
  console.log(`Data entry company "${COMPANY}" (${co.id}) for client ${DEMO_CLIENT}`);
  const groups: { id: string; name: string }[] = (await api('GET', `${C}/groups`)).items;
  const gid = (n: string) => groups.find((g) => g.name === n)!.id;
  const seeded: { id: string; name: string }[] = (await api('GET', `${C}/ledgers`)).items;
  const L: Record<string, string> = Object.fromEntries(seeded.map((l) => [l.name, l.id]));
  const ledger = async (name: string, group: string, extra: Body = {}) => (L[name] = (await api('POST', `${C}/ledgers`, { name, group_id: gid(group), ...extra })).id);

  const R = (rupees: number) => Math.round(rupees * 100);
  await ledger('HDFC Bank Current A/c', 'Bank Accounts', { opening_balance_paise: R(500000), opening_balance_type: 'dr', bank_account_name: COMPANY });
  await ledger('Cash', 'Cash-in-Hand', { opening_balance_paise: R(25000), opening_balance_type: 'dr' });
  await ledger("Proprietor's Capital", 'Capital Account', { opening_balance_paise: R(675000), opening_balance_type: 'cr' });
  await ledger('Furniture & Fixtures', 'Fixed Assets', { opening_balance_paise: R(150000), opening_balance_type: 'dr' });
  const customers = ['Kumar Traders', 'Mani Enterprises', 'Raj Stores'];
  for (const c of customers) await ledger(c, 'Sundry Debtors', { state: 'Tamil Nadu', credit_period_days: 30 });
  await ledger('Sathya Retail (Bengaluru)', 'Sundry Debtors', { state: 'Karnataka', credit_period_days: 45 });
  const suppliers = ['Siva Distributors', 'Arun Suppliers'];
  for (const s of suppliers) await ledger(s, 'Sundry Creditors', { state: 'Tamil Nadu', credit_period_days: 30 });
  for (const x of ['Shop Rent', 'Salaries', 'Electricity', 'Bank Charges', 'Office Expenses']) await ledger(x, 'Indirect Expenses');

  let n = 0;
  const post = async (v: Body) => { await api('POST', `${C}/vouchers`, v); n++; };
  const gst = (taxable: number) => Math.round(taxable * 0.09 * 100) / 100; // 9% CGST + 9% SGST = 18%

  // ── April–November 2026, the same rhythm each month
  const months = ['04', '05', '06', '07', '08', '09', '10', '11'];
  let inv = 0, bill = 0;
  const openBills: { party: string; ref: string; total: number }[] = [];
  for (const [i, m] of months.entries()) {
    const d = (day: number) => `2026-${m}-${String(day).padStart(2, '0')}`;
    // Two sales invoices (intra-state, 18% GST)
    for (const [k, base] of [[0, 42000 + i * 3500], [1, 28500 + i * 2200]] as const) {
      const party = customers[(i + k) % customers.length]!;
      const ref = `LN/${String(++inv).padStart(3, '0')}`;
      const tax = gst(base), total = base + 2 * tax;
      await post({
        voucher_type_code: 'sales', date: d(k ? 18 : 5), party_ledger_id: L[party], place_of_supply: '33', reference_number: ref,
        narration: `Invoice ${ref} to ${party}`,
        entries: [
          { ledger_id: L[party], entry_type: 'dr', amount_paise: R(total), is_party_ledger: true, bill_allocations: [{ bill_ref: ref, method: 'new', amount_paise: R(total), due_date: d(28) }] },
          { ledger_id: L.Sales, entry_type: 'cr', amount_paise: R(base) },
          { ledger_id: L['Output CGST'], entry_type: 'cr', amount_paise: R(tax) },
          { ledger_id: L['Output SGST'], entry_type: 'cr', amount_paise: R(tax) },
        ],
      });
      openBills.push({ party, ref, total });
    }
    // One purchase bill (18% GST)
    const supplier = suppliers[i % suppliers.length]!;
    const pBase = 30000 + i * 1800, pTax = gst(pBase), pTotal = pBase + 2 * pTax;
    const pRef = `PB-${String(++bill).padStart(3, '0')}`;
    await post({
      voucher_type_code: 'purchase', date: d(9), party_ledger_id: L[supplier], place_of_supply: '33', reference_number: pRef,
      narration: `Purchase bill ${pRef} from ${supplier}`,
      entries: [
        { ledger_id: L.Purchases, entry_type: 'dr', amount_paise: R(pBase) },
        { ledger_id: L['Input CGST'], entry_type: 'dr', amount_paise: R(pTax) },
        { ledger_id: L['Input SGST'], entry_type: 'dr', amount_paise: R(pTax) },
        { ledger_id: L[supplier], entry_type: 'cr', amount_paise: R(pTotal), is_party_ledger: true, bill_allocations: [{ bill_ref: pRef, method: 'new', amount_paise: R(pTotal) }] },
      ],
    });
    // Pay last month's supplier bill in full (from May)
    if (i > 0) {
      const prevSupplier = suppliers[(i - 1) % suppliers.length]!;
      const prevBase = 30000 + (i - 1) * 1800, prevTotal = prevBase + 2 * gst(prevBase);
      await post({
        voucher_type_code: 'payment', date: d(12), party_ledger_id: L[prevSupplier], narration: `Paid ${prevSupplier} bill PB-${String(bill - 1).padStart(3, '0')}`,
        entries: [
          { ledger_id: L[prevSupplier], entry_type: 'dr', amount_paise: R(prevTotal), is_party_ledger: true, bill_allocations: [{ bill_ref: `PB-${String(bill - 1).padStart(3, '0')}`, method: 'against', amount_paise: R(prevTotal) }] },
          { ledger_id: L['HDFC Bank Current A/c'], entry_type: 'cr', amount_paise: R(prevTotal) },
        ],
      });
    }
    // Collect the two oldest open invoices, except in November (leaves recent ones outstanding)
    if (m !== '11') {
      for (const b of openBills.splice(0, 2)) {
        await post({
          voucher_type_code: 'receipt', date: d(22), party_ledger_id: L[b.party], narration: `Received from ${b.party} against ${b.ref}`,
          entries: [
            { ledger_id: L['HDFC Bank Current A/c'], entry_type: 'dr', amount_paise: R(b.total) },
            { ledger_id: L[b.party], entry_type: 'cr', amount_paise: R(b.total), is_party_ledger: true, bill_allocations: [{ bill_ref: b.ref, method: 'against', amount_paise: R(b.total) }] },
          ],
        });
      }
    }
    // Monthly expenses
    const bankPay = async (ledgerName: string, amount: number, day: number, narration: string) =>
      post({ voucher_type_code: 'payment', date: d(day), narration, entries: [{ ledger_id: L[ledgerName], entry_type: 'dr', amount_paise: R(amount) }, { ledger_id: L['HDFC Bank Current A/c'], entry_type: 'cr', amount_paise: R(amount) }] });
    await bankPay('Shop Rent', 12000, 3, `Shop rent for ${m}/2026`);
    await bankPay('Salaries', 30000, 28, `Salaries for ${m}/2026`);
    await bankPay('Electricity', 2800 + i * 150, 15, `EB bill ${m}/2026`);
    await post({ voucher_type_code: 'payment', date: d(20), narration: 'Stationery and tea', entries: [{ ledger_id: L['Office Expenses'], entry_type: 'dr', amount_paise: R(1450 + i * 60) }, { ledger_id: L.Cash, entry_type: 'cr', amount_paise: R(1450 + i * 60) }] });
    // Cash withdrawn for the till
    await post({ voucher_type_code: 'contra', date: d(2), narration: 'Cash withdrawn for petty expenses', entries: [{ ledger_id: L.Cash, entry_type: 'dr', amount_paise: R(2000) }, { ledger_id: L['HDFC Bank Current A/c'], entry_type: 'cr', amount_paise: R(2000) }] });
  }

  // ── An inter-state sale (18% IGST) and a credit note against it
  const igBase = 64000, igTax = igBase * 0.18;
  await post({
    voucher_type_code: 'sales', date: '2026-10-11', party_ledger_id: L['Sathya Retail (Bengaluru)'], place_of_supply: '29', reference_number: 'LN/IGST-001',
    narration: 'Inter-state supply to Bengaluru',
    entries: [
      { ledger_id: L['Sathya Retail (Bengaluru)'], entry_type: 'dr', amount_paise: R(igBase + igTax), is_party_ledger: true, bill_allocations: [{ bill_ref: 'LN/IGST-001', method: 'new', amount_paise: R(igBase + igTax) }] },
      { ledger_id: L.Sales, entry_type: 'cr', amount_paise: R(igBase) },
      { ledger_id: L['Output IGST'], entry_type: 'cr', amount_paise: R(igTax) },
    ],
  });
  await post({
    voucher_type_code: 'credit_note', date: '2026-10-25', party_ledger_id: L['Sathya Retail (Bengaluru)'], place_of_supply: '29', reference_number: 'CN-001',
    narration: 'Rate difference on LN/IGST-001',
    entries: [
      { ledger_id: L.Sales, entry_type: 'dr', amount_paise: R(4000) },
      { ledger_id: L['Output IGST'], entry_type: 'dr', amount_paise: R(720) },
      { ledger_id: L['Sathya Retail (Bengaluru)'], entry_type: 'cr', amount_paise: R(4720), is_party_ledger: true, bill_allocations: [{ bill_ref: 'LN/IGST-001', method: 'against', amount_paise: R(4720) }] },
    ],
  });
  console.log(`${n} vouchers posted`);

  // ── November bank statement: the bank's view of the month, plus a charge the books don't have yet
  const bank = L['HDFC Bank Current A/c']!;
  const book: { date: string; narration: string; dr: number; cr: number }[] = [];
  const lines: { date: string; voucher_type_code: string; narration: string | null; entries: { ledger_id: string; entry_type: string; amount_paise: number }[] }[] =
    (await api('GET', `${C}/vouchers?from=2026-11-01&to=2026-11-30&limit=500`)).items;
  for (const v of lines) {
    const full = await api('GET', `${C}/vouchers/${(v as unknown as { id: string }).id}`);
    for (const e of full.entries as { ledger_id: string; entry_type: string; amount_paise: number }[])
      if (e.ledger_id === bank) book.push({ date: full.date, narration: full.narration ?? full.voucher_type_code, dr: e.entry_type === 'dr' ? e.amount_paise : 0, cr: e.entry_type === 'cr' ? e.amount_paise : 0 });
  }
  const statementRows = [
    ...book.map((b) => ({ date: b.date, description: b.narration.toUpperCase().slice(0, 60), credit_paise: b.dr || undefined, debit_paise: b.cr || undefined })),
    { date: '2026-11-29', description: 'SMS ALERT CHARGES', debit_paise: R(17.7) },
    { date: '2026-11-30', description: 'ACCOUNT MAINTENANCE CHARGES', debit_paise: R(236) },
  ];
  const imported = await api('POST', `${C}/banking/accounts/${bank}/statement`, { rows: statementRows });
  // Match the statement lines the books already have (the first suggestion is the exact amount and date).
  const stmt: { id: string; status: string }[] = (await api('GET', `${C}/banking/accounts/${bank}/statement-lines`)).items;
  let matched = 0;
  for (const line of stmt) {
    if (line.status !== 'unmatched') continue;
    const s = await api('GET', `${C}/banking/statement-lines/${line.id}/suggestions`);
    const first = (s.items ?? s)[0] as { entry_id?: string; id?: string } | undefined;
    if (!first) continue;
    await api('POST', `${C}/banking/statement-lines/${line.id}/match`, { entry_id: first.entry_id ?? first.id });
    matched++;
  }
  console.log(`bank statement: ${imported.imported} lines, ${matched} matched, the bank charges left to categorise`);

  const tb = await api('GET', `${C}/reports/trial-balance?from=2026-04-01&to=2027-03-31`);
  const pl = await api('GET', `${C}/reports/profit-and-loss?from=2026-04-01&to=2027-03-31`);
  const bs = await api('GET', `${C}/reports/balance-sheet?from=2026-04-01&to=2027-03-31`);
  console.log(`trial balance ${tb.totals.balanced ? 'balanced' : 'NOT BALANCED'} · net profit ₹${(pl.netProfitPaise / 100).toLocaleString('en-IN')} · balance sheet ${bs.balanced ? 'balanced' : 'NOT BALANCED'}`);
  if (!tb.totals.balanced || !bs.balanced) process.exitCode = 1;
  await companiesForClients();
  console.log(`Sign in as ${DEMO_EMAIL} → Data entry → ${COMPANY}`);
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => closeAppDb());
