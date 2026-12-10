/**
 * Digital Vetri: the outcome of a run compared with the independently prepared expected results
 * (test-data/Digital-Vetri-Expected/expected.json). Shared by the acceptance script and the pack regression test, so
 * both judge a run the same way. Reads only: documents (their outcome), the client's Books (balances, P&L, TB).
 */
import { clientDocuments, eq, transactions, withFirm } from '@ledgerlens/db';
import { holdKind } from '@ledgerlens/core';

type Bal = { ledgerName: string; groupName: string; primaryGroupName: string; closingPaise: number };
const M = { books: '@ledgerlens/modules/data-entry/server/autoBooks', bal: '@ledgerlens/modules/data-entry/server/engine/balances' };

export const TOL = 100; // paise: one rupee rounding
export const rs = (p: number | null | undefined) => (p == null ? '—' : `₹${(p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\b(m s|ms|pvt|private|ltd|limited|the|a c|ac|account)\b/g, ' ').replace(/\s+/g, ' ').trim();

export interface Expected {
  period: { from: string; to: string; openingAsOf: string };
  documents: { path: string; kind: string; outcome: string; why: string }[];
  closing: {
    bank: { name: string; closingPaise: number }[]; cashPaise?: number;
    receivables: { party: string; pendingPaise: number }[]; payables: { party: string; pendingPaise: number }[];
    gst?: Record<string, number | Record<string, number>>; tdsPayablePaise?: number;
    loans: { lender: string; closingPaise: number }[]; fixedAssets?: { name: string; closingPaise: number }[];
    /** any other ledger: closing balance, Dr positive / Cr negative */
    ledgers?: { name: string; closingPaise: number }[];
  };
  pnl: Record<string, number>;
  trialBalance: { totalDrPaise: number; totalCrPaise: number };
  ledgerDetail?: Record<string, number>;
  notVerifiable: string[];
  exceptionFolder?: string; duplicateFolder?: string;
}

export type Row = { area: string; item: string; expected: string; actual: string; ok: boolean | null };
export interface DocOutcome { path: string; expected: string; got: string; docType: string | null; ok: boolean; note: string }

export async function compareDv(firmId: string, clientId: string, exceptionClientId: string | undefined, exp: Expected): Promise<{ rows: Row[]; docRows: string[]; docOk: number; docs: DocOutcome[] }> {
  const { findCompany, inBooks } = (await import(M.books)) as { findCompany(f: string, c: string): Promise<{ id: string } | null>; inBooks<T>(f: string, fn: () => Promise<T>): Promise<T> };
  const { ledgerBalances, profitAndLoss, trialBalance } = (await import(M.bal)) as {
    ledgerBalances(c: string, f: { to?: string }): Promise<Bal[]>;
    trialBalance(c: string, f: { to?: string }): Promise<{ totals: { closingDebitPaise: number; closingCreditPaise: number; balanced: boolean; differencePaise: number } }>;
    profitAndLoss(c: string, f: { from?: string; to?: string }): Promise<{ netProfitPaise: number }>;
  };
  const rows: Row[] = [];
  const check = (area: string, item: string, e: number | null | undefined, act: number | null | undefined) =>
    rows.push({ area, item, expected: rs(e), actual: rs(act), ok: e == null ? null : act != null && Math.abs(e - act) <= TOL });
  const outcomes: DocOutcome[] = [];
  // ---- documents
  const clientIds = [clientId, exceptionClientId].filter((x): x is string => !!x);
  const docs = (await Promise.all(clientIds.map((cid) => withFirm(firmId, (tx) => tx.select().from(clientDocuments).where(eq(clientDocuments.clientId, cid)))))).flat();
  const txns = (await Promise.all(clientIds.map((cid) => withFirm(firmId, (tx) => tx.select({ documentId: transactions.documentId, reviewState: transactions.reviewState, flags: transactions.validationFlags }).from(transactions).where(eq(transactions.clientId, cid)))))).flat();
  const outcomeOf = (d: (typeof docs)[number]): string => {
    const mine = txns.filter((t) => t.documentId === d.id);
    if (d.status === 'cant_read') return 'recheck';
    if (mine.length && mine.every((t) => t.reviewState === 'duplicate')) return 'duplicate';
    const kinds = mine.map((t) => (t.reviewState === 'needs_review' ? holdKind(t.flags ?? []) ?? 'review' : null)).filter(Boolean);
    if (kinds.includes('review')) return 'review';
    if (kinds.includes('recheck')) return 'recheck';
    if (kinds.includes('correction')) return 'correction';
    if (d.result?.held) return 'correction';
    if (!mine.length && (d.result?.duplicates ?? 0) > 0) return 'duplicate';
    if (/order|agreement|stock/.test(d.docType ?? '')) return 'reference';
    // Filed against what the Ledger holds (reconciled / matched to it) without an entry of its own: reconcile only.
    if (!mine.length && (d.result?.check || d.result?.filed === 'reconciled' || d.result?.filed === 'matched')) return 'reconcile_only';
    if (!mine.length && d.result?.filed === 'reference') return 'reference';
    if (d.status === 'needs_check') return 'recheck';
    return 'posted';
  };
  const byName = new Map(docs.map((d) => [d.fileName, d]));
  let docOk = 0;
  const docRows: string[] = [];
  for (const e of exp.documents) {
    const d = byName.get(e.path.replace(/\//g, ' - '));
    const got = d ? outcomeOf(d) : 'not uploaded';
    const allowed = e.outcome.split('|');
    const ok = allowed.includes(got) || (allowed.includes('reconcile_only') && got === 'posted' && !!d?.result?.check);
    if (ok) docOk++;
    outcomes.push({ path: e.path, expected: e.outcome, got, docType: d?.docType ?? null, ok, note: ok ? '' : (d?.result?.note ?? d?.reason ?? '') });
    docRows.push(`| ${ok ? '✅' : '❌'} | ${e.path} | ${e.outcome} | ${got}${d?.docType ? ` (${d.docType})` : ''} | ${ok ? '' : (d?.result?.note ?? d?.reason ?? '').slice(0, 140).replace(/\|/g, '/')} |`);
  }
  rows.push({ area: 'Documents', item: 'outcome as expected', expected: String(exp.documents.length), actual: String(docOk), ok: docOk === exp.documents.length });

  // ---- Books
  const co = await findCompany(firmId, clientId);
  if (!co) rows.push({ area: 'Books', item: 'Books company', expected: 'exists', actual: 'none', ok: false });
  else {
    await inBooks(firmId, async () => {
      const to = exp.period.to;
      const bal = await ledgerBalances(co.id, { to });
      const tb = await trialBalance(co.id, { to });
      const pl = await profitAndLoss(co.id, { from: exp.period.from, to });
      const find = (name: string, groups?: RegExp) => {
        const n = norm(name);
        const pool = bal.filter((b) => !groups || groups.test(b.groupName) || groups.test(b.primaryGroupName));
        // A loose (part-of-the-name) match only when it is the one candidate: "Depreciation" must not pick
        // "Accumulated Depreciation - Computers".
        const exact = pool.find((b) => norm(b.ledgerName) === n);
        if (exact) return exact;
        // Only a ledger whose name holds the expected name ("Vetri Commercial Bank Ltd A/c …4521" for "Vetri Commercial Bank"),
        // never the reverse: "Input IGST - ITC on Hold" must not be read from "Input IGST".
        const loose = pool.filter((b) => norm(b.ledgerName).includes(n));
        return loose.length === 1 ? loose[0] : undefined;
      };
      check('Trial balance', 'total Dr', exp.trialBalance.totalDrPaise, tb.totals.closingDebitPaise);
      check('Trial balance', 'total Cr', exp.trialBalance.totalCrPaise, tb.totals.closingCreditPaise);
      rows.push({ area: 'Trial balance', item: 'Dr = Cr', expected: 'balanced', actual: tb.totals.balanced ? 'balanced' : `off ${rs(tb.totals.differencePaise)}`, ok: tb.totals.balanced });
      check('P&L', 'net profit', exp.pnl.netProfitPaise, pl.netProfitPaise);
      for (const b of exp.closing.bank) check('Bank', b.name, b.closingPaise, find(b.name, /bank/i)?.closingPaise);
      if (exp.closing.cashPaise != null) check('Cash', 'cash in hand', exp.closing.cashPaise, bal.filter((b) => /cash-in-hand|cash in hand/i.test(b.groupName)).reduce((n, b) => n + b.closingPaise, 0));
      for (const r of exp.closing.receivables) check('Receivables', r.party, r.pendingPaise, find(r.party, /debtor/i)?.closingPaise ?? 0);
      for (const p of exp.closing.payables) check('Payables', p.party, p.pendingPaise, -(find(p.party, /creditor/i)?.closingPaise ?? 0));
      for (const l of exp.closing.loans) check('Loans', l.lender, l.closingPaise, -(find(l.lender, /loan|borrow/i)?.closingPaise ?? 0));
      for (const a of exp.closing.fixedAssets ?? []) check('Fixed assets', a.name, a.closingPaise, find(a.name, /fixed asset/i)?.closingPaise);
      const g = exp.closing.gst ?? {};
      for (const [k, label, sign] of [['outputCgst', 'Output CGST', -1], ['outputSgst', 'Output SGST', -1], ['outputIgst', 'Output IGST', -1], ['inputCgst', 'Input CGST', 1], ['inputSgst', 'Input SGST', 1], ['inputIgst', 'Input IGST', 1]] as const) {
        if (typeof g[k] === 'number') check('GST', label, g[k] as number, sign * (find(label)?.closingPaise ?? 0));
      }
      for (const l of exp.closing.ledgers ?? []) check('Ledgers', l.name, l.closingPaise, find(l.name)?.closingPaise ?? 0);
      if (exp.pnl.salesPaise != null) check('P&L', 'sales (net of returns)', exp.pnl.salesPaise, -bal.filter((b) => /sales account/i.test(b.groupName) || /sales account/i.test(b.primaryGroupName)).reduce((n, b) => n + b.closingPaise, 0));
      if (exp.closing.tdsPayablePaise != null) check('TDS', 'TDS payable', exp.closing.tdsPayablePaise, -(find('TDS Payable')?.closingPaise ?? 0));
    });
  }

  return { rows, docRows, docOk, docs: outcomes };
}
