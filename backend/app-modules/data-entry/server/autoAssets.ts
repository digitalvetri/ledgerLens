/**
 * Fixed assets from the client's asset register / depreciation schedule / asset-sale papers, into its Books. Only
 * printed figures are used; Books balances are the authority for what an asset is worth in the books.
 *
 *  - Openings: the register's opening values are checked against the Fixed Assets openings in Books. When Books holds
 *    them as one total that equals the register, the total is split into one ledger per asset (the trial balance does
 *    not move). Any other difference is reported, never forced.
 *  - Depreciation printed for a period inside the books: Journal on the period end, Dr Depreciation / Cr the asset.
 *  - A sale: Journal on the sale date, Dr Buyer (sale price) / Cr the asset (its book value) and the difference to
 *    Profit / Loss on Sale of Assets. The buyer's payment then settles the buyer from the bank statement.
 * Each posting has a reference made of the document and the row, so reading the document again posts nothing twice.
 */
import { and, eq, sql, transactions } from '@ledgerlens/db';
import { holdKind } from '@ledgerlens/core/validate';
import { scheduleBooksSync } from '@ledgerlens/server';
import { isoOf, money, type FactsRaw } from '@ledgerlens/core/doc-facts';
import { classLedgerFor } from '@ledgerlens/core/asset-class';
import { ownLedger } from '@ledgerlens/core/own-ledger';
import { prisma, alive, rawTx } from './lib/prisma';
import { toNum } from './lib/money';
import { postVoucher } from './engine/posting';
import { ledgerBalances } from './engine/balances';
import { AUTO_BOOKS_ACTOR, FROM_REGISTER, findCompany, inBooks } from './autoBooks';
import { MANUAL_NOTE, isManual } from '../../ledger/server/manual';

export interface AssetsOutcome { state: 'posted' | 'held'; note: string }

const DEPRECIATION = { name: 'Depreciation', under: 'Indirect Expenses' };
const PROFIT_ON_SALE = { name: 'Profit on Sale of Assets', under: 'Indirect Incomes' };
const LOSS_ON_SALE = { name: 'Loss on Sale of Assets', under: 'Indirect Expenses' };
const rs = (p: number) => `₹${(p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const key = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

export async function fileAssets(firmId: string, clientId: string, docId: string, f: FactsRaw<'assets'>): Promise<AssetsOutcome> {
  if (await isManual(firmId, clientId)) return { state: 'held', note: MANUAL_NOTE };
  const co = await findCompany(firmId, clientId);
  if (!co) return { state: 'held', note: 'No Books company for this client yet: the asset register is read once the books are set up' };
  return inBooks(firmId, async () => {
    const done: string[] = [], held: string[] = [];
    const groups = await prisma.bookkeepingGroup.findMany({ where: { tallyCompanyId: co.id, ...alive }, select: { id: true, name: true, parentGroupId: true } });
    const faGroup = groups.find((g) => g.name === 'Fixed Assets');
    if (!faGroup) return { state: 'held', note: 'The Books have no Fixed Assets group' };
    // Every group under Fixed Assets (blocks such as "Plant & Machinery" are sub-groups).
    const faIds = new Set([faGroup.id]);
    for (let grew = true; grew;) { grew = false; for (const g of groups) if (g.parentGroupId && faIds.has(g.parentGroupId) && !faIds.has(g.id)) { faIds.add(g.id); grew = true; } }
    const ledgers = await prisma.bookkeepingLedger.findMany({ where: { tallyCompanyId: co.id, ...alive }, select: { id: true, name: true, groupId: true, openingBalancePaise: true, openingBalanceType: true } });
    const faLedgers = () => ledgers.filter((l) => faIds.has(l.groupId));
    const byName = (n: string) => ledgers.find((l) => key(l.name) === key(n));
    const ledgerFor = async (spec: { name: string; under: string }) => {
      const named = ownLedger(spec, ledgers.map((l) => ({ name: l.name, under: groups.find((g) => g.id === l.groupId)?.name ?? '' })));
      const have = byName(named.name);
      if (have) return have.id;
      const g = groups.find((x) => x.name.toLowerCase() === spec.under.toLowerCase());
      const made = await prisma.bookkeepingLedger.create({ data: { tallyCompanyId: co.id, name: spec.name, groupId: g!.id } });
      ledgers.push({ ...made, openingBalancePaise: made.openingBalancePaise, openingBalanceType: made.openingBalanceType });
      return made.id;
    };
    const assetLedger = (name: string) => {
      const own = faLedgers().find((l) => key(l.name) === key(name));
      if (own) return own;
      const all = faLedgers();
      return all.length === 1 ? all[0] : undefined; // one Fixed Assets ledger holds every asset
    };
    // Each posting is keyed by what it is (asset + date), and the older per-document key is still honoured: the same
    // register or schedule sent again as another document finds the journal and does not post it twice.
    const already = async (...refs: string[]) => !!(await prisma.bookkeepingVoucher.findFirst({ where: { tallyCompanyId: co.id, referenceNumber: { in: refs }, status: 'active', ...alive }, select: { id: true } }));
    const refKey = (v: string) => v.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 24);
    const tag = docId.slice(0, 8);

    // 1. Openings
    const from = isoOf(f.period_from);
    const rows = f.assets.map((a) => ({ name: a.name.trim(), opening: money(a.opening), dep: money(a.depreciation) })).filter((a) => a.name);
    const regOpen = rows.reduce((n, a) => n + (a.opening ?? 0), 0);
    if (from && from === co.booksBeginFrom && regOpen > 0) {
      const withOpen = faLedgers().filter((l) => toNum(l.openingBalancePaise));
      const booksOpen = withOpen.reduce((n, l) => n + (l.openingBalanceType === 'dr' ? 1 : -1) * toNum(l.openingBalancePaise), 0);
      if (booksOpen !== regOpen) {
        held.push(`Opening fixed assets: the register says ${rs(regOpen)}, the Books openings ${rs(booksOpen)} — set the openings from the opening trial balance / balance sheet first; nothing was changed`);
      } else if (withOpen.length === 1 && rows.length > 1 && rows.every((a) => a.opening != null) && !rows.some((a) => byName(a.name))) {
        const total = withOpen[0]!;
        for (const a of rows) {
          await prisma.bookkeepingLedger.create({ data: { tallyCompanyId: co.id, name: a.name, groupId: total.groupId, openingBalancePaise: a.opening!, openingBalanceType: 'dr' } });
        }
        await prisma.bookkeepingLedger.update({ where: { id: total.id }, data: { openingBalancePaise: 0 } });
        ledgers.splice(0, ledgers.length, ...(await prisma.bookkeepingLedger.findMany({ where: { tallyCompanyId: co.id, ...alive }, select: { id: true, name: true, groupId: true, openingBalancePaise: true, openingBalanceType: true } })));
        done.push(`opening ${rs(regOpen)} of ${total.name} split into ${rows.length} asset ledgers`);
      } else {
        done.push(`opening fixed assets agree with Books (${rs(regOpen)})`);
      }
    }

    // 2. Depreciation for the period
    const asOf = isoOf(f.as_of);
    for (const [i, a] of rows.entries()) {
      if (!a.dep || a.dep <= 0) continue;
      if (!asOf) { held.push(`${a.name}: the period end is not printed, depreciation ${rs(a.dep)} not posted`); continue; }
      if (asOf < co.booksBeginFrom) continue; // a year before the books: its result is in the openings
      const ref = `DEP-${refKey(a.name)}-${asOf}`;
      if (await already(ref, `DEP-${tag}-${i + 1}`)) continue;
      const l = assetLedger(a.name);
      if (!l) { held.push(`${a.name}: no ledger for this asset under Fixed Assets, depreciation ${rs(a.dep)} not posted`); continue; }
      try {
        await postVoucher(co.id, {
          voucherTypeCode: 'journal', date: asOf, referenceNumber: ref, narration: `Depreciation on ${a.name} for the period ended ${asOf} (asset register)`,
          entries: [{ ledgerId: await ledgerFor(DEPRECIATION), entryType: 'dr', amountPaise: a.dep }, { ledgerId: l.id, entryType: 'cr', amountPaise: a.dep }],
        }, AUTO_BOOKS_ACTOR);
        done.push(`depreciation ${rs(a.dep)} on ${a.name}`);
      } catch (e) { held.push(`${a.name}: depreciation not posted — ${(e as Error).message}`); }
    }

    // 2b. Depreciation the register does not print, worked out from what it does print: straight line (the method the
    // register states), cost ÷ useful life in months, for each month the books cover that has closed (its last day is
    // on or before the latest entry in Books). The month the asset was put to use counts; the month it was sold does not.
    // Credited to the block's Accumulated Depreciation ledger when Books keep one, else to the asset. Once per asset
    // and month (reading the register again, or a later month arriving, adds only what is missing).
    const slm = /\bslm\b|straight[- ]line/i.test(`${f.method ?? ''} ${f.method_note ?? ''}`);
    const monthEnd = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); // m: 1-12
    const ym = (iso: string) => [Number(iso.slice(0, 4)), Number(iso.slice(5, 7))] as const;
    const soldOn = (status: string) => isoOf(status.match(/(?:sold|scrapped|disposed)\D{0,12}(\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4})/i)?.[1] ?? '');
    const SIGNIFICANT = (n: string) => n.toLowerCase().replace(/\(.*?\)|—.*$/g, ' ').split(/[^a-z]+/).filter((w) => w.length >= 4 && !/^(nos|used|with|from|sets?|network|office|business)$/.test(w));
    const accDepLedger = (block: string, name: string) => {
      const acc = ledgers.filter((l) => /acc(umulated)?\.?\s*dep|depreciation (reserve|fund)|provision for depreciation/i.test(l.name));
      const words = new Set([...SIGNIFICANT(block), ...SIGNIFICANT(name)].map((w) => w.slice(0, 6)));
      const hit = acc.filter((l) => SIGNIFICANT(l.name).some((w) => words.has(w.slice(0, 6))));
      return hit.length === 1 ? hit[0] : acc.length === 1 ? acc[0] : undefined;
    };
    const blockLedger = (block: string, name: string) => {
      const own = faLedgers().find((l) => key(l.name) === key(name));
      if (own) return own;
      const b = block.trim() ? faLedgers().find((l) => key(l.name) === key(block)) : undefined;
      // else the client's one ledger for the asset's class ("Laser printer" → Computers & Peripherals)
      return b ?? assetLedger(name) ?? classLedgerFor(`${block} ${name}`, faLedgers());
    };
    const reg = f.assets.map((a) => ({ name: a.name.trim(), cost: money(a.cost), life: Number(String(a.life_months ?? '').replace(/[^\d.]/g, '')) || null, acquired: isoOf(a.acquired), block: (a.block ?? '').trim(), accDep: money(a.acc_dep ?? ''), sold: soldOn(a.status ?? ''), printedDep: money(a.depreciation) }))
      .filter((a) => a.name);
    const latest = (await prisma.bookkeepingVoucher.findMany({ where: { tallyCompanyId: co.id, status: 'active', ...alive }, select: { date: true, referenceNumber: true } }))
      .filter((v) => !String(v.referenceNumber ?? '').startsWith('DEP-')).map((v) => String(v.date).slice(0, 10)).sort().pop() ?? null;
    const posted = new Map<string, number>(); // asset → depreciation this register posted in Books (for its sale)
    let inBooksAlready = 0;
    if (slm && latest) {
      for (const a of reg) {
        if (a.printedDep || !a.cost || !a.life || !a.acquired) continue;
        const monthly = Math.round(a.cost / a.life);
        const credit = accDepLedger(a.block, a.name) ?? blockLedger(a.block, a.name);
        if (!credit) { held.push(`${a.name}: no Fixed Assets / Accumulated Depreciation ledger for it in Books, depreciation not posted`); continue; }
        let [y, m] = ym(a.acquired > co.booksBeginFrom ? a.acquired : co.booksBeginFrom);
        let room = a.accDep != null ? a.cost - a.accDep : a.cost; // never beyond the cost
        for (let guard = 0; guard < 120 && room > 0; guard++, m === 12 ? (y++, m = 1) : m++) {
          const end = monthEnd(y, m);
          if (end > latest) break;
          if (a.sold && end >= monthEnd(...ym(a.sold))) break; // the month of sale does not count
          const amount = Math.min(monthly, room);
          const ref = `DEP-${refKey(a.name)}-${end.slice(0, 7)}`;
          room -= amount;
          posted.set(a.name, (posted.get(a.name) ?? 0) + amount);
          if (await already(ref)) { inBooksAlready++; continue; }
          try {
            await postVoucher(co.id, {
              voucherTypeCode: 'journal', date: end, referenceNumber: ref,
              narration: `Depreciation on ${a.name} for ${end.slice(0, 7)}: SLM, cost ${rs(a.cost)} over ${a.life} months (asset register)`,
              entries: [{ ledgerId: await ledgerFor(DEPRECIATION), entryType: 'dr', amountPaise: amount }, { ledgerId: credit.id, entryType: 'cr', amountPaise: amount }],
            }, AUTO_BOOKS_ACTOR);
            done.push(`depreciation ${rs(amount)} on ${a.name} for ${end.slice(0, 7)}`);
          } catch (e) { held.push(`${a.name}: depreciation for ${end.slice(0, 7)} not posted — ${(e as Error).message}`); }
        }
      }
    }

    // Sold already in Books (its invoice or message booked the sale): the asset was credited, and not by depreciation.
    const soldInBooks = async (ledgerId: string, on: string, words: string[] = []) => (await prisma.bookkeepingVoucherEntry.findMany({
      where: { tallyCompanyId: co.id, ledgerId, entryType: 'cr', voucher: { status: 'active', ...alive } },
      select: { voucher: { select: { date: true, narration: true, entries: { select: { entryType: true, ledger: { select: { name: true } } } } } } },
    })).some(({ voucher: v }) => Math.abs(Date.parse(v.date) - Date.parse(on)) <= 31 * 86_400_000 && !v.entries.some((e) => e.entryType === 'dr' && /^depreciation/i.test(e.ledger.name))
      && (!words.length || words.some((w) => (v.narration ?? '').toLowerCase().includes(w))));

    // The sale invoice waiting in Review for exactly what this register prints: it is answered and posts with the next sync.
    const answerHeldSale = async (on: string, words: string[], cost: number, dep: number): Promise<boolean> => {
      const tx = rawTx();
      const waiting = (await tx.select({ id: transactions.id, at: transactions.txnAt, narration: transactions.narration, flags: transactions.validationFlags }).from(transactions)
        .where(and(eq(transactions.firmId, firmId), eq(transactions.clientId, clientId), eq(transactions.billKind, 'sale'), eq(transactions.reviewState, 'needs_review'), sql`coalesce(${transactions.remarks}, '') not like ${`%${FROM_REGISTER}%`}`, sql`${transactions.validationFlags} @> array['ASSET_SALE_UNCLEAR']::text[]`)))
        .filter((t) => t.at && Math.abs(Date.parse(t.at.toISOString().slice(0, 10)) - Date.parse(on)) <= 3 * 86_400_000 && words.some((w) => (t.narration ?? '').toLowerCase().includes(w)));
      const other = waiting[0]?.flags.filter((x) => x !== 'ASSET_SALE_UNCLEAR') ?? [];
      if (waiting.length !== 1 || holdKind(other)) return false; // more than one fits, or it waits for something else too
      await tx.update(transactions).set({ reviewState: 'auto_approved', validationFlags: other, remarks: `cost ${cost / 100} depreciation ${dep / 100} ${FROM_REGISTER}`, updatedAt: new Date() }).where(eq(transactions.id, waiting[0]!.id));
      await scheduleBooksSync(firmId, clientId, 'asset register');
      return true;
    };

    // 3a. An asset the register shows as sold, sold through an ordinary sales invoice (the price is on the invoice):
    // that invoice is found in Books by its date (within 3 days) and the asset's own words ("printer"). Its sales
    // credit is moved to the asset: Dr Sales (the taxable price), Dr Accumulated Depreciation (to the sale date),
    // Cr the asset at cost, the difference to Profit / Loss on Sale. The invoice's GST and customer stay as booked.
    for (const a of reg.filter((x) => x.sold)) {
      const ref = `SALE-${refKey(a.name)}-${a.sold}`;
      if (await already(ref)) { inBooksAlready++; continue; }
      if (a.cost == null || a.accDep == null) { held.push(`${a.name}: sold on ${a.sold}, but its cost or accumulated depreciation is not printed — the sale was not posted`); continue; }
      const gone = blockLedger(a.block, a.name);
      if (gone && key(gone.name) === key(a.name) && (await soldInBooks(gone.id, a.sold!))) { inBooksAlready++; continue; }
      const words = SIGNIFICANT(a.name);
      const near = (await prisma.bookkeepingVoucher.findMany({ where: { tallyCompanyId: co.id, voucherTypeCode: 'sales', status: 'active', ...alive }, select: { id: true, date: true, narration: true } }))
        .filter((v) => Math.abs(Date.parse(String(v.date).slice(0, 10)) - Date.parse(a.sold!)) <= 3 * 86_400_000 && words.some((w) => (v.narration ?? '').toLowerCase().includes(w)));
      if (!near.length && (await answerHeldSale(a.sold!, words, a.cost, a.accDep + (posted.get(a.name) ?? 0)))) { done.push(`cost and depreciation of ${a.name} given to its sale invoice, which was waiting for them`); continue; }
      if (near.length !== 1) { if (near.length > 1) held.push(`${a.name}: sold on ${a.sold}; more than one sales invoice could be its sale — not posted`); continue; }
      const lines = await prisma.bookkeepingVoucherEntry.findMany({ where: { voucherId: near[0]!.id }, select: { ledgerId: true, entryType: true, amountPaise: true } });
      const salesGroupIds = new Set(groups.filter((g) => /sales/i.test(g.name)).map((g) => g.id));
      const assetIds = new Set(faLedgers().map((x) => x.id));
      if (lines.some((x) => x.entryType === 'cr' && assetIds.has(x.ledgerId))) { inBooksAlready++; continue; } // the invoice itself booked the sale
      const salesLine = lines.find((l) => l.entryType === 'cr' && salesGroupIds.has(ledgers.find((x) => x.id === l.ledgerId)?.groupId ?? ''));
      const assetL = blockLedger(a.block, a.name);
      const accL = accDepLedger(a.block, a.name);
      if (!salesLine || !assetL || !accL) { held.push(`${a.name}: sold on ${a.sold}, but its sales line, asset ledger or accumulated depreciation ledger is not in Books — the sale was not posted`); continue; }
      const price = toNum(salesLine.amountPaise);
      const dep = a.accDep + (posted.get(a.name) ?? 0);
      const diff = price - (a.cost - dep);
      const entries = [
        { ledgerId: salesLine.ledgerId, entryType: 'dr' as const, amountPaise: price },
        { ledgerId: accL.id, entryType: 'dr' as const, amountPaise: dep },
        { ledgerId: assetL.id, entryType: 'cr' as const, amountPaise: a.cost },
      ];
      if (diff > 0) entries.push({ ledgerId: await ledgerFor(PROFIT_ON_SALE), entryType: 'cr' as const, amountPaise: diff });
      if (diff < 0) entries.push({ ledgerId: await ledgerFor(LOSS_ON_SALE), entryType: 'dr' as const, amountPaise: -diff });
      try {
        await postVoucher(co.id, { voucherTypeCode: 'journal', date: a.sold!, referenceNumber: ref, narration: `Sale of ${a.name} (book value ${rs(a.cost - dep)}, sold for ${rs(price)}): moved from Sales to the asset (asset register)`, entries }, AUTO_BOOKS_ACTOR);
        done.push(`sale of ${a.name} for ${rs(price)} (${diff >= 0 ? 'profit' : 'loss'} ${rs(Math.abs(diff))})`);
      } catch (e) { held.push(`${a.name}: sale not posted — ${(e as Error).message}`); }
    }

    // 3. Sales / disposals
    for (const [i, d] of f.disposals.entries()) {
      const name = d.name.trim(), date = isoOf(d.date), sale = money(d.sale_value);
      if (!name) continue;
      // Sold per the register's status, its price on a sales invoice: handled above (3a).
      if ((!date || sale == null) && reg.some((x) => x.sold && key(x.name) === key(name))) continue;
      if (!date || sale == null) { held.push(`${name}: the sale date or price is not printed, nothing posted`); continue; }
      if (!d.buyer.trim()) { held.push(`${name}: the buyer is not printed, nothing posted`); continue; }
      const ref = `SALE-${refKey(name)}-${date}`;
      if (await already(ref, `SALE-${tag}-${i + 1}`)) continue;
      const l = faLedgers().find((x) => key(x.name) === key(name));
      const pool = l ? undefined : blockLedger('', name); // kept in its block's ledger: the sale names the asset
      if (pool && (await soldInBooks(pool.id, date, SIGNIFICANT(name)))) { inBooksAlready++; continue; }
      if (!l) { held.push(`${name}: no ledger for this asset under Fixed Assets, its sale was not posted`); continue; }
      if (await soldInBooks(l.id, date)) { inBooksAlready++; continue; }
      const [bal] = await ledgerBalances(co.id, { to: date, ledgerIds: [l.id] });
      const inBooksValue = bal?.closingPaise ?? 0;
      const printed = money(d.book_value);
      if (printed != null && printed !== inBooksValue) {
        held.push(`${name}: the paper says its book value is ${rs(printed)}, the Books ${rs(inBooksValue)} on ${date} — post the period's depreciation first; the sale was not posted`);
        continue;
      }
      if (inBooksValue <= 0) { held.push(`${name}: the asset has no value in the Books on ${date}, the sale was not posted`); continue; }
      const buyer = byName(d.buyer) ?? { id: await ledgerFor({ name: d.buyer.trim(), under: 'Sundry Debtors' }) };
      const diff = sale - inBooksValue;
      const entries = [
        { ledgerId: buyer.id, entryType: 'dr' as const, amountPaise: sale },
        { ledgerId: l.id, entryType: 'cr' as const, amountPaise: inBooksValue },
      ];
      if (diff > 0) entries.push({ ledgerId: await ledgerFor(PROFIT_ON_SALE), entryType: 'cr' as const, amountPaise: diff });
      if (diff < 0) entries.push({ ledgerId: await ledgerFor(LOSS_ON_SALE), entryType: 'dr' as const, amountPaise: -diff });
      if (sale === 0) entries.shift(); // scrapped for nothing: the whole book value is the loss
      try {
        await postVoucher(co.id, { voucherTypeCode: 'journal', date, referenceNumber: ref, narration: `Sale of ${name} to ${d.buyer.trim()} (book value ${rs(inBooksValue)})`, entries }, AUTO_BOOKS_ACTOR);
        done.push(`sale of ${name} for ${rs(sale)} (${diff >= 0 ? 'profit' : 'loss'} ${rs(Math.abs(diff))})`);
      } catch (e) { held.push(`${name}: sale not posted — ${(e as Error).message}`); }
    }

    if (!done.length && !held.length) return { state: 'posted', note: inBooksAlready ? `Asset register: its ${inBooksAlready} depreciation / sale posting(s) are already in Books — nothing new` : 'Asset register read: nothing to post (no depreciation or sale inside the books\' period)' };
    const note = [done.length ? `Fixed assets: ${done.join('; ')}` : '', held.length ? `Held: ${held.join('; ')}` : ''].filter(Boolean).join(' · ');
    return { state: held.length && !done.length ? 'held' : 'posted', note };
  });
}
