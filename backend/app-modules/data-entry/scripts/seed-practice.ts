/**
 * pnpm --filter @ledgerlens/modules seed:practice
 *
 * A practice company in Books for the demo login (DEMO_EMAIL, default demo@ledgerlens.test), so every screen
 * has something to show: "Sample Traders (practice)", FY 2026-27, April–November 2026. Stock items with item-wise
 * sales and purchases (Inventory, Sales by Item), CGST/SGST and IGST, receipts and payments against bills with some
 * left open (Outstanding, ageing), expenses, contra, journals, credit and debit notes with returns, and a November
 * bank statement partly matched (Reconciliation). No payroll (hidden at the owner's request).
 *
 * Every entry goes through the real API path (dispatch → posting engine, RLS, audit log) in the Books space,
 * as the firm owner. Names are made up. Already there → nothing happens; PRACTICE_RESET=1 rebuilds only this company; PRACTICE_REMOVE=1 deletes it.
 */
import { and, appDb, closeAppDb, DATA_ENTRY_TABLES, deCompanies, eq, sql, user, withFirm, type Tx } from '@ledgerlens/db';
import type { Role } from '../../shared/server/rbac';
import { knownError, PREFIX, runRoutes, toReq } from '../server/lib/dispatch';

const DEMO_EMAIL = process.env.DEMO_EMAIL ?? 'demo@ledgerlens.test';
const COMPANY = 'Sample Traders (practice)';
type Body = Record<string, unknown>;
/** Trade volume: purchases run a little ahead of sales so stock never goes negative and the year shows a normal profit. */
const SCALE = 3;

async function main() {
  const db = appDb();
  const [u] = await db.select({ id: user.id }).from(user).where(eq(user.email, DEMO_EMAIL));
  if (!u) throw new Error(`No user ${DEMO_EMAIL} — run seed:demo first (or set DEMO_EMAIL).`);
  const rows = (await db.execute(sql`select firm_id from ll_user_memberships(${u.id}) where role = 'owner'`)) as unknown as { firm_id: string }[];
  const firmId = rows[0]?.firm_id;
  if (!firmId) throw new Error(`${DEMO_EMAIL} owns no firm.`);
  const inFirm = <T,>(fn: (tx: Tx) => Promise<T>) => withFirm(firmId, fn, { userId: u.id });
  const session = { userId: u.id, firmId, role: 'owner' as Role, impersonating: false, space: 'auditos' as const };

  async function api(method: string, path: string, body?: Body): Promise<any> { // eslint-disable-line @typescript-eslint/no-explicit-any
    const request = new Request(`http://seed.local${PREFIX}${path}`, {
      method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined,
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
    if (process.env.PRACTICE_RESET !== '1' && process.env.PRACTICE_REMOVE !== '1') return console.log(`"${COMPANY}" already exists — run with PRACTICE_RESET=1 to rebuild it.`);
    for (const { id } of existing)
      await inFirm(async (tx) => {
        let left: string[] = DATA_ENTRY_TABLES.filter((t) => t !== 'de_companies').reverse();
        for (let pass = 0; left.length && pass < 40; pass++) {
          const next: string[] = [];
          for (const t of left) {
            try { await tx.transaction((sp) => sp.execute(sql`delete from ${sql.identifier(t)} where company_id = ${id}`)); } catch { next.push(t); }
          }
          left = next;
        }
        if (left.length) throw new Error(`could not clear ${left.join(', ')}`);
        await tx.delete(deCompanies).where(eq(deCompanies.id, id));
      });
    console.log(`previous "${COMPANY}" removed`);
    if (process.env.PRACTICE_REMOVE === '1') return;
  }

  // ── Company and masters
  const co = await api('POST', '/companies', { name: COMPANY, state: 'Tamil Nadu', books_begin_from: '2026-04-01' });
  const C = `/companies/${co.id}`;
  const groups: { id: string; name: string }[] = (await api('GET', `${C}/groups`)).items;
  const gid = (n: string) => groups.find((g) => g.name === n)!.id;
  const L: Record<string, string> = Object.fromEntries(((await api('GET', `${C}/ledgers`)).items as { id: string; name: string }[]).map((l) => [l.name, l.id]));
  const ledger = async (name: string, group: string, extra: Body = {}) => (L[name] = (await api('POST', `${C}/ledgers`, { name, group_id: gid(group), ...extra })).id);
  const R = (rupees: number) => Math.round(rupees * 100);

  await ledger('Indian Bank Current A/c', 'Bank Accounts', { opening_balance_paise: R(400000), opening_balance_type: 'dr', bank_account_name: COMPANY });
  await ledger('Cash', 'Cash-in-Hand', { opening_balance_paise: R(30000), opening_balance_type: 'dr' });
  await ledger("Proprietor's Capital", 'Capital Account', { opening_balance_paise: R(630000), opening_balance_type: 'cr' });
  await ledger('Furniture & Fixtures', 'Fixed Assets', { opening_balance_paise: R(200000), opening_balance_type: 'dr' });
  const local = ['Kavin Textiles', 'Meena Fashions', 'Arul Stores', 'Priya Boutique'];
  for (const c of local) await ledger(c, 'Sundry Debtors', { state: 'Tamil Nadu', credit_period_days: 30 });
  await ledger('Bangalore Garments Co', 'Sundry Debtors', { state: 'Karnataka', credit_period_days: 45 });
  const suppliers = ['Tiruppur Knit Mills', 'Erode Cotton House', 'Salem Packaging'];
  for (const s of suppliers) await ledger(s, 'Sundry Creditors', { state: 'Tamil Nadu', credit_period_days: 30 });
  for (const x of ['Shop Rent', 'Salaries', 'Electricity', 'Freight Charges', 'Bank Charges', 'Office Expenses', 'Depreciation']) await ledger(x, 'Indirect Expenses');
  await ledger('Salary Payable', 'Current Liabilities');

  // Units, godown (bootstrap made one) and stock items: [name, unit, HSN, GST %, buy rate, sell rate]
  const units: { id: string; name: string }[] = (await api('GET', `${C}/inventory/units`)).items;
  const unit = async (name: string) => units.find((x) => x.name.toLowerCase() === name.toLowerCase())?.id ?? (await api('POST', `${C}/inventory/units`, { name })).id;
  const nos = await unit('Nos'), kg = await unit('Kg');
  const godown: string = (await api('GET', `${C}/inventory/godowns`)).items[0].id;
  const ITEMS: [string, string, string, number, number, number][] = [
    ['Cotton T-shirt', nos, '6109', 5, 180, 260],
    ['Polo T-shirt', nos, '6105', 5, 260, 380],
    ['Kids Shorts', nos, '6203', 5, 120, 185],
    ['Track Pants', nos, '6103', 12, 300, 450],
    ['Hoodie', nos, '6110', 12, 520, 780],
    ['Socks (pair)', nos, '6115', 5, 35, 60],
    ['Cotton Yarn 30s', kg, '5205', 5, 260, 320],
    ['Poly Bags (kg)', kg, '3923', 18, 140, 190],
  ];
  const item: Record<string, { id: string; gst: number; buy: number; sell: number }> = {};
  for (const [name, unitId, hsn, gst, buy, sell] of ITEMS)
    item[name] = { gst, buy, sell, id: (await api('POST', `${C}/inventory/items`, { name, unit_id: unitId, hsn_code: hsn, gst_rate_bp: gst * 100, standard_cost_paise: R(buy), standard_price_paise: R(sell), reorder_level_milli: 20_000 })).id };

  // ── Item-wise vouchers. Lines: [item, qty]; tax per item; IGST when out of state.
  let n = 0;
  const post = async (v: Body) => { await api('POST', `${C}/vouchers`, v); n++; };
  const lineTotals = (lines: [string, number][], rateOf: (i: { buy: number; sell: number }) => number) => {
    let taxable = 0, tax = 0;
    const items = lines.map(([name, q]) => {
      const qty = Math.round(q * SCALE);
      const it = item[name]!, rate = rateOf(it), amt = R(rate * qty), t = Math.round((amt * it.gst) / 100);
      taxable += amt; tax += t;
      return { it, qty, rate, amt, name };
    });
    return { items, taxable, tax };
  };
  const trade = async (o: {
    type: 'sales' | 'purchase' | 'credit_note' | 'debit_note'; date: string; party: string; ref: string; lines: [string, number][];
    igst?: boolean; billRef?: string; narration: string; due?: string;
  }) => {
    const selling = o.type === 'sales' || o.type === 'debit_note';
    const { items, taxable, tax } = lineTotals(o.lines, (i) => (o.type === 'sales' || o.type === 'credit_note' ? i.sell : i.buy));
    const half = Math.floor(tax / 2), total = taxable + tax;
    // sales & debit note: party Dr / income or purchases Cr; purchase & credit note: the reverse.
    const partySide = selling ? 'dr' : 'cr', other = selling ? 'cr' : 'dr';
    const book = o.type === 'sales' || o.type === 'credit_note' ? L.Sales : L.Purchases;
    const outTax = o.type === 'sales' || o.type === 'credit_note';
    const tx = (k: 'CGST' | 'SGST' | 'IGST') => L[`${outTax ? 'Output' : 'Input'} ${k}`];
    const method = o.type === 'sales' || o.type === 'purchase' ? 'new' : 'against';
    await post({
      voucher_type_code: o.type, date: o.date, party_ledger_id: L[o.party], place_of_supply: o.igst ? '29' : '33', reference_number: o.ref, narration: o.narration,
      entries: [
        { ledger_id: L[o.party], entry_type: partySide, amount_paise: total, is_party_ledger: true, bill_allocations: [{ bill_ref: o.billRef ?? o.ref, method, amount_paise: total, ...(o.due ? { due_date: o.due } : {}) }] },
        { ledger_id: book, entry_type: other, amount_paise: taxable },
        ...(o.igst
          ? [{ ledger_id: tx('IGST'), entry_type: other, amount_paise: tax }]
          : [{ ledger_id: tx('CGST'), entry_type: other, amount_paise: half }, { ledger_id: tx('SGST'), entry_type: other, amount_paise: tax - half }]),
      ],
      items: items.map((x) => ({
        stock_item_id: x.it.id, godown_id: godown, direction: o.type === 'sales' || o.type === 'debit_note' ? 'out' : 'in',
        qty_milli: x.qty * 1000, rate_paise: R(x.rate), amount_paise: x.amt, gst_rate_bp: x.it.gst * 100,
      })),
    });
    return total;
  };
  const money = async (type: 'receipt' | 'payment', date: string, party: string, ref: string, amount: number, narration: string) =>
    post({
      voucher_type_code: type, date, party_ledger_id: L[party], narration,
      entries: type === 'receipt'
        ? [{ ledger_id: L['Indian Bank Current A/c'], entry_type: 'dr', amount_paise: amount }, { ledger_id: L[party], entry_type: 'cr', amount_paise: amount, is_party_ledger: true, bill_allocations: [{ bill_ref: ref, method: 'against', amount_paise: amount }] }]
        : [{ ledger_id: L[party], entry_type: 'dr', amount_paise: amount, is_party_ledger: true, bill_allocations: [{ bill_ref: ref, method: 'against', amount_paise: amount }] }, { ledger_id: L['Indian Bank Current A/c'], entry_type: 'cr', amount_paise: amount }],
    });
  const expense = (date: string, ledgerName: string, amount: number, narration: string, from = 'Indian Bank Current A/c') =>
    post({ voucher_type_code: 'payment', date, narration, entries: [{ ledger_id: L[ledgerName], entry_type: 'dr', amount_paise: R(amount) }, { ledger_id: L[from], entry_type: 'cr', amount_paise: R(amount) }] });

  const months = ['04', '05', '06', '07', '08', '09', '10', '11'];
  const openSales: { party: string; ref: string; total: number; month: number }[] = [];
  const openBills: { party: string; ref: string; total: number }[] = [];
  let inv = 0, pb = 0;
  for (const [i, m] of months.entries()) {
    const d = (day: number) => `2026-${m}-${String(day).padStart(2, '0')}`;
    // Purchases first (stock in), so sales never run stock below zero.
    const s1 = suppliers[i % 2]!, s2 = suppliers[2]!;
    for (const [sup, lines, day] of [
      [s1, [['Cotton T-shirt', 100], ['Polo T-shirt', 55], ['Kids Shorts', 50], ['Socks (pair)', 130]], 3],
      [s1, [['Track Pants', 32], ['Hoodie', 14], ['Cotton Yarn 30s', 55]], 4],
      [s2, [['Poly Bags (kg)', 17]], 6],
    ] as [string, [string, number][], number][]) {
      const ref = `PB-${String(++pb).padStart(3, '0')}`;
      const total = await trade({ type: 'purchase', date: d(day), party: sup, ref, lines, narration: `Purchase bill ${ref} from ${sup}` });
      openBills.push({ party: sup, ref, total });
    }
    // Three local sales and, every other month, one inter-state (IGST) sale.
    const sales: [string, [string, number][], number, boolean][] = [
      [local[i % 4]!, [['Cotton T-shirt', 60 + i * 2], ['Socks (pair)', 120]], 8, false],
      [local[(i + 1) % 4]!, [['Polo T-shirt', 35], ['Kids Shorts', 45], ['Track Pants', 20]], 14, false],
      [local[(i + 2) % 4]!, [['Hoodie', 12], ['Cotton Yarn 30s', 50], ['Poly Bags (kg)', 15]], 21, false],
    ];
    if (i % 2 === 1) sales.push(['Bangalore Garments Co', [['Cotton T-shirt', 50], ['Polo T-shirt', 25], ['Track Pants', 15]], 25, true]);
    for (const [party, lines, day, igst] of sales) {
      const ref = `ST/${String(++inv).padStart(3, '0')}`;
      const total = await trade({ type: 'sales', date: d(day), party, ref, lines, igst, due: d(Math.min(day + 7, 28)), narration: `Invoice ${ref} to ${party}` });
      openSales.push({ party, ref, total, month: i });
    }
    // Collections: everything from two months ago, except one Aug invoice left unpaid (overdue for ageing).
    for (const s of openSales.filter((x) => x.month === i - 2)) {
      if (s.ref === 'ST/015') continue;
      await money('receipt', d(26), s.party, s.ref, s.total, `Received from ${s.party} against ${s.ref}`);
    }
    // Supplier payments: last month's bills (Nov bills stay open → Payables).
    for (const b of openBills.splice(0, i === 0 ? 0 : 3)) await money('payment', d(10), b.party, b.ref, b.total, `Paid ${b.party} bill ${b.ref}`);
    // Expenses, cash and journals.
    await expense(d(2), 'Shop Rent', 15000, `Shop rent ${m}/2026`);
    await post({ voucher_type_code: 'contra', date: d(5), narration: 'Cash withdrawn for petty expenses', entries: [{ ledger_id: L.Cash, entry_type: 'dr', amount_paise: R(5000) }, { ledger_id: L['Indian Bank Current A/c'], entry_type: 'cr', amount_paise: R(5000) }] });
    await expense(d(16), 'Electricity', 3200 + i * 120, `EB bill ${m}/2026`);
    await expense(d(18), 'Freight Charges', 1800 + i * 50, 'Transport to customers', 'Cash');
    await expense(d(20), 'Office Expenses', 900 + i * 40, 'Stationery and tea', 'Cash');
    await post({ voucher_type_code: 'journal', date: d(28), narration: `Salaries for ${m}/2026 due`, entries: [{ ledger_id: L.Salaries, entry_type: 'dr', amount_paise: R(36000) }, { ledger_id: L['Salary Payable'], entry_type: 'cr', amount_paise: R(36000) }] });
    if (m !== '11') await expense(d(28), 'Salary Payable', 36000, `Salaries paid ${m}/2026`);
    if (['06', '09'].includes(m)) await post({ voucher_type_code: 'journal', date: d(30), narration: 'Quarterly depreciation on furniture (10% p.a.)', entries: [{ ledger_id: L.Depreciation, entry_type: 'dr', amount_paise: R(5000) }, { ledger_id: L['Furniture & Fixtures'], entry_type: 'cr', amount_paise: R(5000) }] });
  }
  // Returns: a sales return (credit note) and a purchase return (debit note), with stock moving back.
  await trade({ type: 'credit_note', date: '2026-11-17', party: local[1]!, ref: 'CN-001', billRef: 'ST/023', lines: [['Kids Shorts', 5]], narration: 'Sales return: 5 kids shorts (size issue) on ST/023' });
  await trade({ type: 'debit_note', date: '2026-11-19', party: suppliers[1]!, ref: 'DN-001', billRef: 'PB-022', lines: [['Track Pants', 4]], narration: 'Purchase return: 4 track pants (damaged) on PB-022' });
  await expense('2026-11-30', 'Bank Charges', 354, 'Quarterly account maintenance charges');
  console.log(`${n} vouchers posted`);

  // ── November bank statement: the bank's copy of the month plus two charges the books don't have.
  const bank = L['Indian Bank Current A/c']!;
  const book: { date: string; narration: string; dr: number; cr: number }[] = [];
  for (const v of (await api('GET', `${C}/vouchers?from=2026-11-01&to=2026-11-30&limit=500`)).items as { id: string }[]) {
    const full = await api('GET', `${C}/vouchers/${v.id}`);
    for (const e of full.entries as { ledger_id: string; entry_type: string; amount_paise: number }[])
      if (e.ledger_id === bank) book.push({ date: full.date, narration: full.narration ?? full.voucher_type_code, dr: e.entry_type === 'dr' ? e.amount_paise : 0, cr: e.entry_type === 'cr' ? e.amount_paise : 0 });
  }
  const statementRows = [
    ...book.map((b) => ({ date: b.date, description: b.narration.toUpperCase().slice(0, 60), credit_paise: b.dr || undefined, debit_paise: b.cr || undefined })),
    { date: '2026-11-27', description: 'SMS ALERT CHARGES', debit_paise: R(17.7) },
    { date: '2026-11-29', description: 'NEFT FROM PRIYA BOUTIQUE ADVANCE', credit_paise: R(10000) },
  ];
  const imported = await api('POST', `${C}/banking/accounts/${bank}/statement`, { rows: statementRows });
  let matched = 0;
  for (const line of (await api('GET', `${C}/banking/accounts/${bank}/statement-lines`)).items as { id: string; status: string }[]) {
    if (line.status !== 'unmatched') continue;
    const s = await api('GET', `${C}/banking/statement-lines/${line.id}/suggestions`);
    const first = (s.items ?? s)[0] as { entry_id?: string; id?: string } | undefined;
    if (!first) continue;
    await api('POST', `${C}/banking/statement-lines/${line.id}/match`, { entry_id: first.entry_id ?? first.id });
    matched++;
  }
  console.log(`bank statement: ${imported.imported} lines, ${matched} matched, 2 left to categorise`);

  const tb = await api('GET', `${C}/reports/trial-balance?from=2026-04-01&to=2027-03-31`);
  const pl = await api('GET', `${C}/reports/profit-and-loss?from=2026-04-01&to=2027-03-31`);
  const bs = await api('GET', `${C}/reports/balance-sheet?from=2026-04-01&to=2027-03-31`);
  console.log(`trial balance ${tb.totals.balanced ? 'balanced' : 'NOT BALANCED'} · net profit ₹${(pl.netProfitPaise / 100).toLocaleString('en-IN')} · balance sheet ${bs.balanced ? 'balanced' : 'NOT BALANCED'}`);
  if (!tb.totals.balanced || !bs.balanced) process.exitCode = 1;
  console.log(`Sign in as ${DEMO_EMAIL} → Books → ${COMPANY}`);
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => closeAppDb());
