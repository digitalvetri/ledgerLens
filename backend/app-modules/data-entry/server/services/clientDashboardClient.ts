/**
 * BOOKKEEPING · CLIENT DASHBOARD — the script that runs INSIDE the page.
 *
 * This function is never called on the server. clientDashboardApp.ts
 * embeds its source text (`clientDashboardApp.toString()`) in the HTML and
 * invokes it in the browser with the data bundle. So it must stay fully
 * self-contained: no imports, no references to anything outside its own
 * body, and every DOM object reached through the `win` / `doc` parameters
 * (the server build has no DOM types, hence `any`).
 *
 * It computes every report from the bundle for the chosen period — month,
 * quarter or full year, optionally against the prior period — and renders
 * the FinAccounting-style views: Overview, Profit & Loss, Balance Sheet,
 * Sales by Item, Ledger Accounts, Trial Balance, Bank Reconciliation,
 * Debtors, Creditors, Journal Entries, Comparison and the Sales / Purchase registers.
 * Every string that reaches innerHTML goes through esc().
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
export function clientDashboardApp(win: any, doc: any, B: any): void {
  // Inside the app the screen already carries the brand mark: only one shows. On paper and on its own the page keeps its own.
  if (win.self !== win.top) doc.documentElement.classList.add('framed')
  // User login: the same page and figures in everyday words, for a reader who is not an accountant.
  const easy = Boolean(B.easy)
  // ── formatting ───────────────────────────────────────────────────────────
  const esc = (s: any) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
  const num = (paise: number, d = 2) => (Math.abs(paise) / 100).toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d })
  const amt = (paise: number, d = 2) => (paise === 0 ? '—' : paise < 0 ? `(${num(paise, d)})` : num(paise, d))
  const rs = (paise: number) => `${paise < 0 ? '−' : ''}₹${num(paise, 0)}`
  const pct = (v: number | null) => (v === null || !isFinite(v) ? '—' : `${v.toFixed(1)}%`)
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  const monthName = (ym: string, long = false) => {
    const [y, m] = ym.split('-').map(Number)
    return long ? new Date(y, m - 1, 1).toLocaleString('en-IN', { month: 'long', year: 'numeric' }) : `${MONTHS[m - 1]} ${String(y).slice(2)}`
  }
  const fmtDate = (iso: string | null) => {
    if (!iso) return '—'
    const [y, m, d] = iso.split('-').map(Number)
    return `${String(d).padStart(2, '0')} ${MONTHS[m - 1]} ${String(y).slice(2)}`
  }
  const daysBetween = (a: string, b: string) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000)
  const lastDay = (ym: string) => { const [y, m] = ym.split('-').map(Number); return `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}` }

  // ── model ────────────────────────────────────────────────────────────────
  const L: any[] = B.ledgers
  const M: string[] = B.months
  const DIRECT_INC = ['Sales Accounts', 'Direct Incomes']
  const DIRECT_EXP = ['Purchase Accounts', 'Direct Expenses']
  const CUR_ASSETS = ['Current Assets', 'Sundry Debtors', 'Bank Accounts', 'Cash-in-Hand']
  const CUR_LIAB = ['Current Liabilities', 'Sundry Creditors', 'Duties & Taxes']

  type Period = { key: string; label: string; start: number; end: number } // month indexes, inclusive
  const quarters: Period[] = []
  for (let q = 0; q * 3 < M.length; q++) {
    const s = q * 3, e = Math.min(M.length - 1, s + 2)
    quarters.push({ key: `Q${q + 1}`, label: `Q${q + 1} (${MONTHS[Number(M[s].slice(5)) - 1]}–${MONTHS[Number(M[e].slice(5)) - 1]} ${M[e].slice(0, 4)})`, start: s, end: e })
  }
  const monthly: Period[] = M.map((m, i) => ({ key: m, label: monthName(m, true), start: i, end: i }))
  const yearly: Period[] = [{ key: 'FY', label: `Full year FY ${B.fy.label}`, start: 0, end: M.length - 1 }]

  const state: any = { view: 'dashboard', mode: 'yearly', period: yearly[0], compare: false, ledger: null, search: '', vtype: '', bank: '',
    cmp: { on: { last: true, year: true, custom: false }, from: null, to: null, figs: ['revenue', 'cogs', 'opex', 'net'], trend: 'net', barType: 'columns', trendType: 'line', opened: false } }
  // Open on the period the operator was looking at.
  ;(() => {
    const s = M.indexOf(B.initial.from.slice(0, 7)), e = M.indexOf(B.initial.to.slice(0, 7))
    if (s < 0 || e < 0) return
    if (s === e) { state.mode = 'monthly'; state.period = monthly[s]; return }
    const q = quarters.find((x) => x.start === s && x.end === e)
    if (q) { state.mode = 'quarterly'; state.period = q }
  })()

  const periodsFor = (mode: string) => (mode === 'monthly' ? monthly : mode === 'quarterly' ? quarters : yearly)
  const priorOf = (p: Period): Period | null => {
    const list = periodsFor(state.mode)
    const i = list.findIndex((x) => x.key === p.key)
    return i > 0 ? list[i - 1] : null
  }
  const endDate = (p: Period) => lastDay(M[p.end])
  const startDate = (p: Period) => `${M[p.start]}-01`

  /** Debit-positive movement of a ledger over a period. */
  const move = (l: any, p: Period) => { let dr = 0, cr = 0; for (let i = p.start; i <= p.end; i++) { dr += l.dr[i]; cr += l.cr[i] } return { dr, cr } }
  /** Balance at the start of a period (FY opening + earlier months). */
  const openAt = (l: any, p: Period) => { let b = l.ob; for (let i = 0; i < p.start; i++) b += l.dr[i] - l.cr[i]; return b }
  const closeAt = (l: any, p: Period) => { const mv = move(l, p); return openAt(l, p) + mv.dr - mv.cr }

  /** Stock in hand at the end of a month of the timeline (earlier months, then this FY); -1 = before it starts. */
  const stockAt = (t: number): number => (t < 0 ? B.stock?.before : B.stock?.ends[t]) ?? 0
  const stockOf = (p: Period) => { const h = B.histMonths.length; return { open: stockAt(h + p.start - 1), close: stockAt(h + p.end) } }

  function pl(p: Period) {
    const rows = L.filter((l) => l.pl).map((l) => { const mv = move(l, p); return { l, inc: mv.cr - mv.dr, exp: mv.dr - mv.cr } })
    const pick = (f: (r: any) => boolean, key: 'inc' | 'exp') => rows.filter(f).map((r) => ({ name: r.l.n, group: r.l.g, amt: r[key] })).filter((x) => x.amt !== 0)
    const directInc = pick((r) => r.l.nat === 'income' && DIRECT_INC.includes(r.l.p), 'inc')
    const otherInc = pick((r) => r.l.nat === 'income' && !DIRECT_INC.includes(r.l.p), 'inc')
    const cogs = pick((r) => r.l.nat === 'expenses' && DIRECT_EXP.includes(r.l.p), 'exp')
    const opex = pick((r) => r.l.nat === 'expenses' && !DIRECT_EXP.includes(r.l.p), 'exp')
    const sum = (xs: any[]) => xs.reduce((s, x) => s + x.amt, 0)
    const st = stockOf(p)
    // Goods still in stock are not a cost yet: opening stock + purchases and direct costs - closing stock.
    if (st.open) cogs.unshift({ name: 'Opening stock', group: 'Stock-in-Hand', amt: st.open })
    if (st.close) cogs.push({ name: 'Less: Closing stock (not yet sold)', group: 'Stock-in-Hand', amt: -st.close })
    const revenue = sum(directInc), other = sum(otherInc), cogsT = sum(cogs), opexT = sum(opex)
    const gross = revenue - cogsT
    const net = gross + other - opexT
    return {
      directInc, otherInc, cogs, opex, revenue, other, totalIncome: revenue + other, cogsT, opexT, gross, net,
      grossPct: revenue ? (gross / revenue) * 100 : null, netPct: revenue + other ? (net / (revenue + other)) * 100 : null,
    }
  }

  /** Open bills of one side as at a date. */
  function outstanding(side: 'receivable' | 'payable', asOf: string) {
    const grp = side === 'receivable' ? 'Sundry Debtors' : 'Sundry Creditors'
    const sign = side === 'receivable' ? 1 : -1
    const bills = (B.bills as any[]).filter((b) => L[b.l].p === grp && b.d <= asOf).map((b) => {
      const settled = b.set.filter((s: any) => s[0] <= asOf).reduce((t: number, s: any) => t + s[1], 0)
      const age = daysBetween(b.due || b.d, asOf)
      return { party: L[b.l].n, li: b.l, ref: b.ref, d: b.d, due: b.due, amt: Math.abs(b.amt), settled: Math.abs(settled), pending: Math.abs(b.amt) - Math.abs(settled), age }
    }).filter((b) => b.pending > 0)
    const byParty = new Map<string, any>()
    for (const l of L.filter((x) => x.p === grp)) {
      const li = L.indexOf(l)
      let bal = l.ob
      for (let i = 0; i < M.length && M[i] <= asOf.slice(0, 7); i++) bal += l.dr[i] - l.cr[i]
      const out = sign * bal
      if (out <= 0) continue
      byParty.set(l.n, { name: l.n, li, outstanding: out, bills: [], billed: 0, settled: 0, last: null, oldest: null })
    }
    for (const b of bills) {
      const p = byParty.get(b.party)
      if (!p) continue
      p.bills.push(b); p.billed += b.amt; p.settled += b.settled
      p.last = !p.last || b.d > p.last ? b.d : p.last
      p.oldest = p.oldest === null || b.age > p.oldest ? b.age : p.oldest
    }
    const parties = [...byParty.values()].sort((a, b) => b.outstanding - a.outstanding)
    const total = parties.reduce((s, p) => s + p.outstanding, 0)
    const buckets = [
      { label: '< 30 days', color: '#10b981', min: -99999, max: 30, amount: 0, count: 0 },
      { label: '31–60 days', color: '#3b82f6', min: 31, max: 60, amount: 0, count: 0 },
      { label: '61–90 days', color: '#f59e0b', min: 61, max: 90, amount: 0, count: 0 },
      { label: '> 90 days', color: '#dc2626', min: 91, max: 99999, amount: 0, count: 0 },
    ]
    for (const b of bills) { const k = buckets.find((x) => b.age >= x.min && b.age <= x.max); if (k && byParty.has(b.party)) { k.amount += b.pending; k.count++ } }
    return { parties, total, bills: bills.filter((b) => byParty.has(b.party)).sort((a, b) => b.age - a.age), buckets }
  }

  function workingCapital(p: Period) {
    let ca = 0, cl = 0
    for (const l of L) {
      if (CUR_ASSETS.includes(l.p)) ca += closeAt(l, p)
      else if (CUR_LIAB.includes(l.p)) cl -= closeAt(l, p)
    }
    ca += stockOf(p).close
    return { ca, cl, wc: ca - cl }
  }

  const inPeriod = (d: string, p: Period) => d >= startDate(p) && d <= endDate(p)

  // ── small renderers ──────────────────────────────────────────────────────
  const badge = (tone: string, text: string) => `<span class="badge badge-${tone}">${esc(text)}</span>`
  const ageBadge = (days: number | null) => days === null ? badge('gray', 'On account') : days > 90 ? badge('red', '90+ days') : days > 60 ? badge('amber', '61–90 days') : days > 30 ? badge('blue', '31–60 days') : badge('green', '< 30 days')
  const change = (cur: number, prior: number | null | undefined) => {
    if (prior === null || prior === undefined) return ''
    if (prior === 0) return '<td class="change-col muted">—</td>'
    const c = ((cur - prior) / Math.abs(prior)) * 100
    return `<td class="change-col"><span class="${c >= 0 ? 'change-up' : 'change-dn'}">${c >= 0 ? '▲' : '▼'} ${Math.abs(c).toFixed(1)}%</span></td>`
  }
  const kpiDelta = (cur: number, prior: number | null | undefined) => {
    if (prior === null || prior === undefined || prior === 0) return ''
    const c = ((cur - prior) / Math.abs(prior)) * 100
    return `<div class="kpi-change ${c >= 0 ? 'up' : 'down'}">${c >= 0 ? '▲' : '▼'} ${Math.abs(c).toFixed(1)}% ${easy ? 'than the period before' : 'vs prior'}</div>`
  }
  const empty = (text: string) => `<div class="empty">${esc(text)}</div>`
  const reportHeader = (title: string, meta: string, right: string) =>
    `<div class="report-header"><div><div class="report-title">${esc(title)}</div><div class="report-meta">${meta}</div></div><div class="report-right">${right}</div></div>`
  const reportArea = (title: string, meta: string, right: string, body: string) => `<div class="report-area">${reportHeader(title, meta, right)}${body}</div>`
  const card = (title: string, right: string, body: string, cls = '') =>
    `<div class="chart-card ${cls}"><div class="chart-header"><div class="chart-title">${esc(title)}</div>${right}</div>${body}</div>`

  function trendSvg() {
    const data = M.map((m, i) => {
      let inc = 0, exp = 0
      for (const l of L) {
        if (!l.pl) continue
        if (l.nat === 'income') inc += l.cr[i] - l.dr[i]
        else exp += l.dr[i] - l.cr[i]
      }
      return { label: MONTHS[Number(m.slice(5)) - 1], inc, exp, profit: inc - exp, sel: i >= state.period.start && i <= state.period.end }
    })
    if (!data.some((d) => d.inc || d.exp)) return empty('No income or expenses recorded in this financial year yet.')
    // Months after the last one with any entry are still to come: bars stay empty and the profit line stops.
    let last = data.length - 1
    while (last > 0 && !data[last].inc && !data[last].exp) last--
    const highlight = state.mode !== 'yearly'
    const W = 720, H = 240, PL = 66, PR = 12, PT = 12, PB = 28
    const cw = W - PL - PR, ch = H - PT - PB
    const nice = (v: number) => { if (v <= 0) return 0; const p = Math.pow(10, Math.floor(Math.log10(v))); const f = v / p; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p }
    const max = nice(Math.max(100, ...data.flatMap((d) => [d.inc, d.exp, d.profit])))
    const min = -nice(-Math.min(0, ...data.map((d) => d.profit)))
    const y = (v: number) => PT + ch - ((v - min) / (max - min)) * ch
    const slot = cw / data.length, bw = Math.min(18, slot * 0.3)
    let s = `<svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" role="img" aria-label="Revenue vs expenses by month">`
    for (const f of [0, 0.25, 0.5, 0.75, 1]) {
      const v = min + (max - min) * f, yy = y(v)
      s += `<line x1="${PL}" y1="${yy}" x2="${W - PR}" y2="${yy}" stroke="#eef0f5"/><text x="${PL - 6}" y="${yy + 4}" text-anchor="end" font-size="10" fill="#9ca3af">₹${Math.round(v / 100).toLocaleString('en-IN')}</text>`
    }
    const pts: string[] = []
    data.forEach((d, i) => {
      const cx = PL + slot * (i + 0.5), y0 = y(0)
      if (d.sel && highlight) s += `<rect x="${cx - slot / 2 + 2}" y="${PT}" width="${slot - 4}" height="${ch}" fill="#eef2ff" rx="4"/>`
      s += `<rect x="${cx - bw - 1.5}" y="${y(d.inc)}" width="${bw}" height="${Math.max(0, y0 - y(d.inc))}" rx="3" fill="#4f46e5" fill-opacity=".85"><title>${d.label} revenue ₹${num(d.inc, 0)}</title></rect>`
      s += `<rect x="${cx + 1.5}" y="${y(d.exp)}" width="${bw}" height="${Math.max(0, y0 - y(d.exp))}" rx="3" fill="#dc2626" fill-opacity=".6"><title>${d.label} expenses ₹${num(d.exp, 0)}</title></rect>`
      s += `<text x="${cx}" y="${H - 8}" text-anchor="middle" font-size="11" fill="${d.sel && highlight ? '#4f46e5' : '#6b7280'}" font-weight="${d.sel && highlight ? 700 : 400}">${d.label}</text>`
      if (i <= last) pts.push(`${cx},${y(d.profit)}`)
    })
    s += `<polyline points="${pts.join(' ')}" fill="none" stroke="#10b981" stroke-width="2.5" stroke-linejoin="round"/>`
    s += pts.map((p, i) => { const [cx, cy] = p.split(','); return `<circle cx="${cx}" cy="${cy}" r="3.5" fill="#10b981" stroke="#fff" stroke-width="1.5"><title>${data[i].label} profit ₹${num(data[i].profit, 0)}</title></circle>` }).join('')
    return s + `</svg><div class="legend"><span><i style="background:#4f46e5"></i>${easy ? 'Income' : 'Revenue'}</span><span><i style="background:#dc2626"></i>Expenses</span><span><i style="background:#10b981"></i>Profit</span></div>`
  }

  function doughnutSvg(a: number, b: number, center: string, centerColor: string, la: string, lb: string) {
    const total = Math.max(0, a) + Math.max(0, b)
    const R = 62, C = 2 * Math.PI * R
    let s = '<svg viewBox="0 0 180 180" width="190" height="190" role="img" aria-label="Profit and loss breakdown">'
    if (!total) s += `<circle cx="90" cy="90" r="${R}" fill="none" stroke="#e8eaf0" stroke-width="24"/>`
    else {
      const seg = (v: number, off: number, col: string) => `<circle cx="90" cy="90" r="${R}" fill="none" stroke="${col}" stroke-width="24" stroke-dasharray="${(v / total) * C} ${C}" stroke-dashoffset="${(-off / total) * C}" transform="rotate(-90 90 90)"/>`
      s += seg(Math.max(0, a), 0, '#10b981') + seg(Math.max(0, b), Math.max(0, a), '#dc2626')
    }
    s += `<text x="90" y="84" text-anchor="middle" font-size="10" fill="#6b7280">${esc(center)}</text><text x="90" y="103" text-anchor="middle" font-size="15" font-weight="700" fill="${centerColor}">${esc(la)}</text></svg>`
    return s + `<div class="legend"><span><i style="background:#10b981"></i>Net profit</span><span><i style="background:#dc2626"></i>${esc(lb)}</span></div>`
  }

  // ── views ────────────────────────────────────────────────────────────────
  // ── comparison: one period against last month / last year / any other months ──
  // One timeline of months: the earlier months the bundle carries, then this FY's.
  const T: string[] = [...B.histMonths, ...M]
  const H: number = B.histMonths.length
  const NET: number[][] = L.map((l) => [...l.h, ...M.map((_, i) => l.dr[i] - l.cr[i])])
  /** Balance (debit-positive) of each ledger just before the timeline starts. */
  const BASE: number[] = L.map((l) => l.ob - l.h.reduce((s: number, x: number) => s + x, 0))
  const hasEntries: boolean[] = T.map((_, t) => NET.some((n) => n[t] !== 0))
  /** The last FY month worth showing: today's, or a later one that already has entries. */
  const lastMonth = (() => {
    let t = T.indexOf(B.asOf.slice(0, 7))
    if (t < 0) t = B.asOf.slice(0, 7) < T[0] ? H : T.length - 1
    for (let i = T.length - 1; i > t; i--) if (hasEntries[i]) { t = i; break }
    return Math.max(t, H)
  })()

  type Range = { from: number; to: number } // timeline indexes, inclusive
  type Series = Range & { key: string; label: string; color: string; has: boolean; figs: Record<string, number> }
  // good: 1 = more is better, -1 = less is better, 0 = neither.
  const FIGS = [
    { key: 'revenue', label: 'Revenue', good: 1 }, { key: 'other', label: 'Other income', good: 1 }, { key: 'cogs', label: 'Cost of goods sold', good: -1 },
    { key: 'gross', label: 'Gross profit', good: 1 }, { key: 'opex', label: 'Operating expenses', good: -1 }, { key: 'net', label: 'Net profit', good: 1 },
    { key: 'receivable', label: 'Receivable (at end)', good: 0 }, { key: 'payable', label: 'Payable (at end)', good: 0 }, { key: 'cash', label: 'Cash & bank (at end)', good: 1 },
  ]
  if (easy) {
    const plain: Record<string, string> = {
      revenue: 'Sales', cogs: 'Direct costs', gross: 'Profit before running costs', opex: 'Running costs', net: 'Final profit or loss',
      receivable: 'Customers owe you (at end)', payable: 'You owe suppliers (at end)', cash: 'Money in bank and cash (at end)',
    }
    FIGS.forEach((f) => { f.label = plain[f.key] ?? f.label })
  }
  const figOf = (k: string) => FIGS.find((f) => f.key === k)!

  const netOver = (li: number, r: Range) => { let s = 0; for (let t = r.from; t <= r.to; t++) s += NET[li][t]; return s }
  function figures(r: Range): Record<string, number> {
    const o: Record<string, number> = { revenue: 0, other: 0, cogs: 0, gross: 0, opex: 0, net: 0, receivable: 0, payable: 0, cash: 0 }
    L.forEach((l, li) => {
      if (l.pl) {
        const v = netOver(li, r)
        if (l.nat === 'income') o[DIRECT_INC.includes(l.p) ? 'revenue' : 'other'] -= v
        else if (l.nat === 'expenses') o[DIRECT_EXP.includes(l.p) ? 'cogs' : 'opex'] += v
        return
      }
      const bal = BASE[li] + netOver(li, { from: 0, to: r.to })
      if (l.p === 'Sundry Debtors') o.receivable += Math.max(0, bal)
      else if (l.p === 'Sundry Creditors') o.payable += Math.max(0, -bal)
      else if (l.p === 'Bank Accounts' || l.p === 'Cash-in-Hand') o.cash += bal
    })
    o.cogs += stockAt(r.from - 1) - stockAt(r.to)
    o.gross = o.revenue - o.cogs
    o.net = o.gross + o.other - o.opex
    return o
  }
  const rangeLabel = (r: Range) => {
    if (r.from === r.to) return monthName(T[r.from])
    const a = T[r.from], b = T[r.to]
    return `${a.slice(0, 4) === b.slice(0, 4) ? MONTHS[Number(a.slice(5)) - 1] : monthName(a)}–${monthName(b)}`
  }
  /** A quarter or year still running counts only its months so far, so it is compared like with like. */
  const currentRange = (p: Period): Range => {
    const from = H + p.start, to = H + p.end
    return { from, to: from <= lastMonth ? Math.min(to, lastMonth) : to }
  }
  const customRange = (): Range => {
    const a = state.cmp.from ?? Math.max(0, H + state.period.start - 2), b = state.cmp.to ?? a
    return { from: Math.min(a, b), to: Math.max(a, b) }
  }
  const lastName = () => (state.mode === 'quarterly' ? 'Last quarter' : 'Last month')

  function seriesFor(p: Period, on: any): Series[] {
    const cur = currentRange(p)
    const out: Series[] = []
    const add = (key: string, color: string, r: Range) => {
      if (r.from < 0) return
      let has = false
      for (let t = r.from; t <= r.to; t++) has = has || hasEntries[t]
      out.push({ key, color, ...r, label: rangeLabel(r), has, figs: figures(r) })
    }
    const back = (n: number): Range => ({ from: cur.from - n, to: cur.to - n })
    add('cur', '#4f46e5', cur)
    // For a full year the period before IS last year.
    const size = p.end - p.start + 1
    if (on.last && size < M.length) add('last', '#d97706', back(size))
    if (on.year) add('year', '#0d9488', back(12))
    if (on.custom) add('custom', '#be185d', customRange())
    return out
  }

  const signed = (v: number) => (v < 0 ? `−₹${num(v, 0)}` : `₹${num(v, 0)}`)
  const short = (v: number) => {
    const a = Math.abs(v) / 100, sg = v < 0 ? '−' : ''
    const n = (x: number) => x.toLocaleString('en-IN', { maximumFractionDigits: 1 })
    return `${sg}₹${a >= 1e7 ? n(a / 1e7) + ' Cr' : a >= 1e5 ? n(a / 1e5) + ' L' : a >= 1e3 ? n(a / 1e3) + 'K' : n(a)}`
  }
  /** "▲ ₹1,200 (8.0%)"; a percentage only where it means something (same sign, not from zero). */
  const diffText = (cur: number, was: number) => {
    const d = cur - was
    if (!d) return 'No change'
    const p = was !== 0 && (cur === 0 || cur > 0 === was > 0) ? ` (${Math.abs((d / was) * 100).toFixed(1)}%)` : ''
    return `${d > 0 ? '▲' : '▼'} ₹${num(d, 0)}${p}`
  }
  const diffCls = (cur: number, was: number, good: number) => (!good || cur === was ? 'muted' : (cur > was) === (good > 0) ? 'change-up' : 'change-dn')

  /** Round axis steps covering lo..hi, always through zero. */
  function ticks(lo: number, hi: number) {
    const raw = Math.max(hi - lo, 100) / 4, p = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / p
    const step = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p
    const out: number[] = []
    for (let k = Math.floor(lo / step); k <= Math.ceil(hi / step); k++) out.push(k * step)
    return out
  }
  const legend = (list: { color: string; label: string }[]) => list.length < 2 ? '' : `<div class="legend">${list.map((x) => `<span><i style="background:${x.color}"></i>${esc(x.label)}</span>`).join('')}</div>`

  /** An upright bar from the zero line (y = b) to its value (y = e), rounded at the value end. */
  const column = (bx: number, bw: number, b: number, to: number, color: string, tip: string) => {
    const dir = to <= b ? -1 : 1, h = Math.max(1, Math.abs(to - b)), r = Math.min(4, h, bw / 2), e = b + dir * h
    return `<path d="M${bx} ${b}V${e - dir * r}Q${bx} ${e} ${bx + r} ${e}H${bx + bw - r}Q${bx + bw} ${e} ${bx + bw} ${e - dir * r}V${b}Z" fill="${color}" data-tip="${esc(tip)}"/>`
  }

  const BAR_TYPES = [['columns', 'Column chart'], ['rows', 'Bar chart (sideways)'], ['dots', 'Dot chart'], ['change', 'Change in ₹']]
  const TREND_TYPES = [['line', 'Line chart'], ['area', 'Area chart'], ['columns', 'Column chart']]
  const typeSel = (key: string, types: string[][], name: string) =>
    `<label class="chart-type no-print">Chart type <select id="cmp-${key}" data-cmpset="${key}" aria-label="Chart type for ${esc(name)}">${types.map(([k, label]) => `<option value="${k}"${k === state.cmp[key] ? ' selected' : ''}>${esc(label)}</option>`).join('')}</select></label>`

  /** The comparison in the chart type chosen. */
  function compareChart(all: Series[], keys: string[]) {
    const type = state.cmp.barType
    if (type === 'rows' || type === 'dots') return compareRows(all, keys, type === 'dots')
    if (type !== 'change') return compareBars(all, keys)
    const cur = all[0], rest = all.slice(1).filter((s) => s.has)
    if (!cur.has || !rest.length) return empty('Nothing to compare with: tick another period that has entries.')
    return compareBars(rest.map((s) => ({ ...s, label: `${cur.label} less ${s.label}`, figs: Object.fromEntries(keys.map((k) => [k, cur.figs[k] - s.figs[k]])) })), keys, true)
  }

  /** The same comparison lying down: one row per figure, as bars or as dots on one line. */
  function compareRows(all: Series[], keys: string[], dots: boolean) {
    const ss = all.filter((s) => s.has)
    if (!ss.length) return empty('No entries in these periods yet.')
    const bh = 14, row = dots ? 38 : ss.length * (bh + 2) + 18
    const W = 1060, PL = 150, PR = 60, PT = 6, PB = 26, HT = PT + PB + row * keys.length
    const vals = ss.flatMap((s) => keys.map((k) => s.figs[k]))
    const tk = ticks(Math.min(0, ...vals), Math.max(0, ...vals))
    const lo = tk[0], hi = tk[tk.length - 1]
    const x = (v: number) => PL + ((v - lo) / (hi - lo)) * (W - PL - PR)
    let s = `<svg viewBox="0 0 ${W} ${HT}" role="img" aria-label="Comparison of ${esc(ss.map((q) => q.label).join(', '))}">`
    for (const v of tk) s += `<line x1="${x(v)}" y1="${PT}" x2="${x(v)}" y2="${HT - PB}" stroke="${v === 0 ? '#9ca3af' : '#eef0f5'}"/><text x="${x(v)}" y="${HT - 8}" text-anchor="middle" font-size="11" fill="#6b7280">${short(v)}</text>`
    keys.forEach((k, i) => {
      const top = PT + row * i, mid = top + row / 2
      s += `<rect class="hit" x="0" y="${top}" width="${W}" height="${row}" fill="transparent" data-tip="${esc([figOf(k).label, ...ss.map((q) => `${q.label}: ${signed(q.figs[k])}`)].join('|'))}"/>`
      s += `<text x="${PL - 12}" y="${mid + 4}" text-anchor="end" font-size="11" fill="#4b5563">${esc(figOf(k).label.replace(' (at end)', ''))}</text>`
      if (dots) {
        const xs = ss.map((q) => x(q.figs[k]))
        s += `<line x1="${Math.min(...xs)}" y1="${mid}" x2="${Math.max(...xs)}" y2="${mid}" stroke="#d1d5db" stroke-width="2"/>`
        // The selected period is drawn last, so it is never hidden under another.
        ss.slice().reverse().forEach((q) => { s += `<circle cx="${x(q.figs[k])}" cy="${mid}" r="6" fill="${q.color}" stroke="#fff" stroke-width="2" data-tip="${esc(`${figOf(k).label}|${q.label}: ${signed(q.figs[k])}`)}"/>` })
        return
      }
      const y0 = mid - (ss.length * (bh + 2) - 2) / 2
      ss.forEach((q, j) => {
        const v = q.figs[k]
        if (!v) return
        const by = y0 + j * (bh + 2), b = x(0), dir = v > 0 ? 1 : -1, w = Math.max(1, Math.abs(x(v) - b)), r = Math.min(4, w), e = b + dir * w
        s += `<path d="M${b} ${by}H${e - dir * r}Q${e} ${by} ${e} ${by + r}V${by + bh - r}Q${e} ${by + bh} ${e - dir * r} ${by + bh}H${b}Z" fill="${q.color}" data-tip="${esc(`${figOf(k).label}|${q.label}: ${signed(v)}`)}"/>`
        if (j === 0) s += `<text x="${e + dir * 6}" y="${by + 11}" text-anchor="${v > 0 ? 'start' : 'end'}" font-size="11" font-weight="600" fill="#1a1a2e">${short(v)}</text>`
      })
    })
    return `<div class="cmp-chart">${s}</svg></div>${legend(ss)}`
  }

  /** Grouped bars: one cluster per figure, one bar per period. */
  function compareBars(all: Series[], keys: string[], named = false) {
    const ss = all.filter((s) => s.has)
    if (!ss.length) return empty('No entries in these periods yet.')
    const W = 1060, HT = 280, PL = 70, PR = 10, PT = 18, PB = 30
    const vals = ss.flatMap((s) => keys.map((k) => s.figs[k]))
    const tk = ticks(Math.min(0, ...vals), Math.max(0, ...vals))
    const lo = tk[0], hi = tk[tk.length - 1]
    const y = (v: number) => PT + (1 - (v - lo) / (hi - lo)) * (HT - PT - PB)
    const slot = (W - PL - PR) / keys.length
    // User login, one period alone: broad bars, green for good, red for costs or a loss.
    const alone = easy && ss.length === 1 && !named
    const toneOf = (k: string, v: number) => (v < 0 || figOf(k).good < 0 || k === 'payable' ? '#e0564a' : '#22a06b')
    const bw = Math.min(alone ? 72 : 24, (slot * 0.7) / ss.length - 2)
    let s = `<svg viewBox="0 0 ${W} ${HT}" role="img" aria-label="Comparison of ${esc(ss.map((x) => x.label).join(', '))}">`
    for (const v of tk) s += `<line x1="${PL}" y1="${y(v)}" x2="${W - PR}" y2="${y(v)}" stroke="${v === 0 ? '#9ca3af' : '#eef0f5'}"/><text x="${PL - 8}" y="${y(v) + 4}" text-anchor="end" font-size="11" fill="#6b7280">${short(v)}</text>`
    keys.forEach((k, i) => {
      const mid = PL + slot * (i + 0.5), x0 = mid - (ss.length * (bw + 2) - 2) / 2
      s += `<rect class="hit" x="${PL + slot * i}" y="${PT}" width="${slot}" height="${HT - PT - PB}" fill="transparent" data-tip="${esc([figOf(k).label, ...ss.map((x) => `${x.label}: ${signed(x.figs[k])}`)].join('|'))}"/>`
      ss.forEach((x, j) => {
        const v = x.figs[k]
        if (!v) return
        const bx = x0 + j * (bw + 2), b = y(0), e = v > 0 ? Math.min(y(v), b - 1) : Math.max(y(v), b + 1)
        s += column(bx, bw, b, e, alone ? toneOf(k, v) : x.color, `${figOf(k).label}|${x.label}: ${signed(v)}`)
        if (j === 0) s += `<text x="${bx + bw / 2}" y="${v > 0 ? e - 5 : e + 13}" text-anchor="middle" font-size="11" font-weight="600" fill="#1a1a2e">${short(v)}</text>`
      })
      s += `<text x="${mid}" y="${HT - 8}" text-anchor="middle" font-size="${keys.length > 6 ? 9.5 : 11}" fill="#4b5563">${esc(figOf(k).label.replace(' (at end)', ''))}</text>`
    })
    return `<div class="cmp-chart">${s}</svg></div>${named && ss.length === 1 ? `<div class="legend"><span><i style="background:${ss[0].color}"></i>${esc(ss[0].label)}</span></div>` : legend(ss)}`
  }

  /** One figure month by month: this financial year against the year before. */
  function compareTrend(key: string) {
    const point = (t: number): number | null => (t >= 0 && t <= lastMonth && hasEntries[t] ? figures({ from: t, to: t })[key] : null)
    const lines = [
      { label: 'Last year', color: '#0d9488', v: M.map((_, i) => point(H + i - 12)) },
      { label: `This year (FY ${B.fy.label})`, color: '#4f46e5', v: M.map((_, i) => point(H + i)) },
    ].filter((l) => l.v.some((v) => v !== null))
    if (!lines.length) return empty('No entries in these two years yet.')
    const W = 1060, HT = 250, PL = 70, PR = 14, PT = 14, PB = 28
    const vals = lines.flatMap((l) => l.v).filter((v): v is number => v !== null)
    const tk = ticks(Math.min(0, ...vals), Math.max(0, ...vals))
    const lo = tk[0], hi = tk[tk.length - 1]
    const y = (v: number) => PT + (1 - (v - lo) / (hi - lo)) * (HT - PT - PB)
    const slot = (W - PL - PR) / M.length, x = (i: number) => PL + slot * (i + 0.5)
    let s = `<svg viewBox="0 0 ${W} ${HT}" role="img" aria-label="${esc(figOf(key).label)} by month, this year and last year">`
    for (const v of tk) s += `<line x1="${PL}" y1="${y(v)}" x2="${W - PR}" y2="${y(v)}" stroke="${v === 0 ? '#9ca3af' : '#eef0f5'}"/><text x="${PL - 8}" y="${y(v) + 4}" text-anchor="end" font-size="11" fill="#6b7280">${short(v)}</text>`
    let marks = '' // bars go above the hover bands, so each shows its own figure
    M.forEach((m, i) => { s += `<text x="${x(i)}" y="${HT - 8}" text-anchor="middle" font-size="11" fill="#4b5563">${MONTHS[Number(m.slice(5)) - 1]}</text>` })
    const type = state.cmp.trendType
    if (type === 'columns') {
      const bars = lines.slice().reverse(), bw = Math.min(24, (slot * 0.7) / bars.length - 2)
      bars.forEach((l, j) => l.v.forEach((v, i) => {
        if (v) marks += column(x(i) - (bars.length * (bw + 2) - 2) / 2 + j * (bw + 2), bw, y(0), y(v), l.color, `${figOf(key).label}|${monthName(T[H + i - (l.label === 'Last year' ? 12 : 0)])}: ${signed(v)}`)
      }))
    } else for (const l of lines) {
      // A month without entries breaks the line; it is not a zero.
      let d = '', pen = false
      l.v.forEach((v, i) => { if (v === null) { pen = false; return } d += `${pen ? 'L' : 'M'}${x(i)} ${y(v)}`; pen = true })
      if (type === 'area') {
        // Each unbroken run of months is filled down to the zero line.
        for (let i = 0; i < l.v.length; i++) {
          if (l.v[i] === null) continue
          let e = i, run = `M${x(i)} ${y(0)}`
          for (; e < l.v.length && l.v[e] !== null; e++) run += `L${x(e)} ${y(l.v[e]!)}`
          s += `<path d="${run}L${x(e - 1)} ${y(0)}Z" fill="${l.color}" fill-opacity=".14"/>`
          i = e
        }
      }
      s += `<path d="${d}" fill="none" stroke="${l.color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`
      l.v.forEach((v, i) => { if (v !== null) s += `<circle cx="${x(i)}" cy="${y(v)}" r="4" fill="${l.color}" stroke="#fff" stroke-width="2"/>` })
    }
    M.forEach((_, i) => {
      const tip = lines.slice().reverse().flatMap((l) => { const v = l.v[i]; return v === null ? [] : [`${monthName(T[H + i - (l.label === 'Last year' ? 12 : 0)])}: ${signed(v)}`] })
      if (tip.length) s += `<rect class="hit" x="${PL + slot * i}" y="${PT}" width="${slot}" height="${HT - PT - PB}" fill="transparent" data-tip="${esc([figOf(key).label, ...tip].join('|'))}"/>`
    })
    return `<div class="cmp-chart">${s}${marks}</svg></div>${legend(lines.slice().reverse())}`
  }

  /** The month the comparison opens on when a whole year is selected: the latest with entries. */
  function latestMonth(): Period {
    let t = lastMonth
    while (t > H && !hasEntries[t]) t--
    return monthly[t - H]
  }
  /** First visit while on "Yearly": start from the month's result, which is what a comparison is usually for. */
  function openCompare() {
    if (!state.cmp.opened && state.mode === 'yearly') { state.mode = 'monthly'; state.period = latestMonth() }
    state.cmp.opened = true
  }
  const seriesTitle = (s: Series) => s.key === 'cur' ? s.label : `${s.key === 'last' ? lastName() : s.key === 'year' ? 'Last year' : 'Chosen'} · ${s.label}`

  /** On the Overview: the month's (or chosen quarter's) result beside last month and last year. */
  function compareCard() {
    const p = state.mode === 'yearly' ? latestMonth() : state.period
    const ss = seriesFor(p, { last: true, year: true, custom: false })
    const missing = ss.filter((s) => !s.has).map((s) => s.label)
    return card(`${easy ? 'How' : 'Result of'} ${rangeLabel(currentRange(p))}${easy ? ' went' : ''} — compared with last ${state.mode === 'quarterly' ? 'quarter' : 'month'} and last year`,
      '<button type="button" class="btn btn-outline btn-sm no-print" data-go="compare">Open comparison →</button>',
      `<div class="chart-body">${compareBars(ss, ['revenue', 'cogs', 'opex', 'net'])}${missing.length ? `<div class="legend">No entries in ${esc(missing.join(', '))}</div>` : ''}</div>`)
  }

  function viewCompare() {
    const c = state.cmp, p: Period = state.period, full = p.end - p.start + 1 >= M.length
    const ss = seriesFor(p, c.on), cur = ss[0], rest = ss.slice(1)
    const figs = c.figs.map(figOf)
    const cu = customRange()
    const tick = (id: string, attr: string, on: boolean, label: string, color = '') =>
      `<label><input type="checkbox" id="${id}" ${attr}${on ? ' checked' : ''}>${color ? `<i style="background:${color}"></i>` : ''}${esc(label)}</label>`
    const monthSel = (id: string, key: string, at: number) => `<select id="${id}" data-cmpset="${key}" aria-label="${key === 'from' ? 'From month' : 'To month'}">${T.map((m, t) => `<option value="${t}"${t === at ? ' selected' : ''}>${monthName(m)}</option>`).join('')}</select>`
    const bar = `<div class="cmp-bar">
      <div class="cmp-row"><b>Compare with</b>${full ? '' : tick('cmp-last', 'data-cmp="last"', c.on.last, lastName(), '#d97706')}${tick('cmp-year', 'data-cmp="year"', c.on.year, 'Last year', '#0d9488')}${tick('cmp-custom', 'data-cmp="custom"', c.on.custom, 'Other months', '#be185d')}${c.on.custom ? `${monthSel('cmp-from', 'from', cu.from)}<span>to</span>${monthSel('cmp-to', 'to', cu.to)}` : ''}</div>
      <div class="cmp-row"><b>Figures</b>${FIGS.map((f) => tick(`fig-${f.key}`, `data-fig="${f.key}"`, c.figs.includes(f.key), f.label)).join('')}</div>
    </div>`
    const notes: string[] = []
    if (cur.to < H + p.end) notes.push(`${p.label} is still running, so only ${cur.label} is compared, against the same months.`)
    if (T[cur.to] === B.asOf.slice(0, 7)) notes.push(`${monthName(T[cur.to], true)} counts entries up to ${fmtDate(B.asOf)} only.`)
    const odd = ss.find((s) => s.to - s.from !== cur.to - cur.from)
    if (odd) notes.push(`${odd.label} is not the same number of months as ${cur.label}, so the totals are not like for like.`)
    const missing = ss.filter((s) => !s.has).map((s) => s.label)
    if (missing.length) notes.push(`No entries in ${missing.join(', ')}.`)

    const tiles = figs.map((f: any) => `<div class="kpi-card"><div class="kpi-label">${esc(f.label)}</div><div class="kpi-value">${cur.has ? signed(cur.figs[f.key]) : '—'}</div>${rest.map((s) => `<div class="kpi-change">${s.has && cur.has ? `<span class="${diffCls(cur.figs[f.key], s.figs[f.key], f.good)}">${diffText(cur.figs[f.key], s.figs[f.key])}</span>` : '<span class="muted">No entries</span>'} <span class="muted">vs ${esc(s.label)}</span></div>`).join('')}</div>`).join('')

    const head = `<thead><tr><th>Particulars</th>${ss.map((s) => `<th class="amount"><span class="cmp-dot" style="background:${s.color}"></span>${esc(seriesTitle(s))}</th>${s.key === 'cur' ? '' : '<th class="amount">Change</th>'}`).join('')}</tr></thead>`
    const line = (label: string, get: (s: Series) => number, good: number) => `<tr><td>${esc(label)}</td>${ss.map((s) => `<td class="amount">${s.has ? amt(get(s)) : '—'}</td>${s.key === 'cur' ? '' : `<td class="amount"><span class="${s.has && cur.has ? diffCls(get(cur), get(s), good) : 'muted'}">${s.has && cur.has ? diffText(get(cur), get(s)) : '—'}</span></td>`}`).join('')}</tr>`

    // Every income and expense account, largest first.
    const heads = (nat: string) => L.map((l, li) => ({ l, vals: new Map(ss.map((s) => [s.key, (nat === 'income' ? -1 : 1) * netOver(li, s)])) }))
      .filter((x) => x.l.pl && x.l.nat === nat && [...x.vals.values()].some((v) => v !== 0))
      .sort((a, b) => Math.max(...[...b.vals.values()].map(Math.abs)) - Math.max(...[...a.vals.values()].map(Math.abs)))
    const span = ss.length * 2
    const block = (title: string, nat: string, good: number) => {
      const rows = heads(nat)
      return `<tr class="section-hdr"><td colspan="${span}">${title}</td></tr>${rows.length ? rows.map((x) => line(x.l.n, (s) => x.vals.get(s.key) ?? 0, good)).join('') : `<tr><td colspan="${span}" class="muted">None in these periods</td></tr>`}`
    }
    const trendSel = `<select id="cmp-trend" data-cmpset="trend" aria-label="Figure to show month by month">${FIGS.map((f) => `<option value="${f.key}"${f.key === c.trend ? ' selected' : ''}>${esc(f.label)}</option>`).join('')}</select>`
    return `${bar}${notes.length ? `<p class="cmp-note">${esc(notes.join(' '))}</p>` : ''}
      <div class="cmp-tiles">${tiles}</div>
      ${card(rest.length ? `${cur.label} compared with ${rest.map((s) => s.label).join(' and ')}` : `Result of ${cur.label}`, typeSel('barType', BAR_TYPES, 'the comparison'), `<div class="chart-body">${compareChart(ss, c.figs)}</div>`)}
      ${card(`${figOf(c.trend).label} month by month — this year and last year`, `<div class="chart-tools">${typeSel('trendType', TREND_TYPES, 'the month-by-month chart')}${trendSel}</div>`, `<div class="chart-body">${compareTrend(c.trend)}</div>`)}
      ${reportArea('Figures compared', esc(ss.map((s) => s.label).join(' · ')), '', `<table class="report-table">${head}<tbody>${figs.map((f: any) => line(f.label, (s) => s.figs[f.key], f.good)).join('')}</tbody></table>`)}
      ${reportArea('Income and expenses, account by account', 'Largest first', '', `<table class="report-table">${head}<tbody>${block('Income', 'income', 1)}${block('Expenses', 'expenses', -1)}</tbody></table>`)}`
  }

  /** User login: the period at a glance, and the questions the pages answer. */
  function inShort(p: Period, c: ReturnType<typeof pl>, deb: any) {
    const costs = c.cogsT + c.opexT
    const cash = L.filter((l) => l.p === 'Bank Accounts' || l.p === 'Cash-in-Hand').reduce((s, l) => s + closeAt(l, p), 0)
    const word = c.net > 0 ? 'Your profit' : c.net < 0 ? 'Your loss' : 'No profit, no loss'
    const why = !c.totalIncome && !costs ? 'Nothing is entered for this period yet.'
      : c.totalIncome > 0 && costs > 0 ? `For every <b>₹100</b> you earned, you spent <b>₹${num((costs / c.totalIncome) * 10000, 0)}</b>.`
        : ''
    const ico = (d: string) => `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
    const who = '<circle cx="9" cy="8" r="3.5"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6'
    const ask = [
      ['debtors', deb.total ? 'Who has to pay me?' : 'Has everyone paid me?', `${who}M18 8v6M15.5 10.5 18 8l2.5 2.5"/>`], ['creditors', 'Whom do I have to pay?', `${who}M16 11h6"/>`],
      ['pl', 'Where did my money go?', '<path d="M12 3a9 9 0 109 9h-9z"/><path d="M16 3.9A9 9 0 0120.1 8H16z"/>'], ['bank', 'Does my bank match?', '<path d="M3 10l9-6 9 6M5 10v8M19 10v8M9 10v8M15 10v8M3 20h18"/>'],
      ['compare', 'Am I doing better?', '<path d="M5 20v-6M9 20V8M15 20v-9M19 20V4M2 20h20"/>'],
    ]
    return `<section class="hero">
        <div class="hero-sum">
          <div class="hero-part"><span class="hero-ico in">${ico('<path d="M17 7L7 17M7 9v8h8"/>')}</span><div><span>You earned</span><b>${rs(c.totalIncome)}</b></div></div>
          <i class="hero-sign">−</i>
          <div class="hero-part"><span class="hero-ico out">${ico('<path d="M7 17L17 7M9 7h8v8"/>')}</span><div><span>You spent</span><b>${rs(costs)}</b></div></div>
          <i class="hero-sign">=</i>
          <div class="hero-end ${c.net > 0 ? 'good' : c.net < 0 ? 'bad' : ''}"><span>${word}</span><b>${rs(Math.abs(c.net))}</b></div>
        </div>
        <div class="hero-foot"><span class="hero-cash">${ico('<rect x="3" y="6" width="18" height="13" rx="2"/><path d="M3 10h18M16 15h2"/>')}Money in bank and cash <b>${rs(cash)}</b></span>${why ? `<p>${why}</p>` : ''}</div>
      </section>
      <div class="ask no-print">${ask.map(([v, q, d]) => `<button type="button" data-go="${v}">${ico(d)}${esc(q)}</button>`).join('')}</div>`
  }

  function viewDashboard() {
    const p = state.period, prior = state.compare ? priorOf(p) : null
    const cur = pl(p), pr = prior ? pl(prior) : null
    const deb = outstanding('receivable', endDate(p)), cred = outstanding('payable', endDate(p))
    const wc = workingCapital(p)
    const netUp = cur.net >= 0
    const note = (text: string, color = '') => !text ? '' : `<div class="kpi-change${color ? '' : ' muted'}"${color ? ` style="color:${color}"` : ''}>${esc(text)}</div>`
    const outOf100 = (v: number | null) => (v === null ? '' : v < 0 ? 'Costs were more than sales' : `₹${v.toFixed(0)} left from every ₹100 of sales`)
    const people = (n: number, who: string) => (n ? `${n} ${who}${n === 1 ? '' : 's'} → See who` : '')
    // The figure and its name say it; a line under them only where it adds a fact. The accounting name shows on hover.
    const words: Record<string, [string, string]> = !easy ? {} : {
      'Revenue (period)': ['Your sales', kpiDelta(cur.revenue, pr?.revenue)],
      'Gross profit': ['Profit before running costs', note(outOf100(cur.grossPct)) + kpiDelta(cur.gross, pr?.gross)],
      'Net profit': ['Your final profit', kpiDelta(cur.net, pr?.net)],
      'Net loss': ['Your final loss', kpiDelta(cur.net, pr?.net)],
      'Total debtors (receivable)': ['Customers have to pay you', note(people(deb.parties.length, 'customer'), deb.parties.length ? '#d97706' : '')],
      'Total creditors (payable)': ['You have to pay suppliers', note(people(cred.parties.length, 'supplier'), cred.parties.length ? '#dc2626' : '')],
      'Net working capital': ['Money free to run the business', note(`You have ${rs(wc.ca)} · ${wc.cl < 0 ? `Paid ahead ${rs(-wc.cl)}` : `To pay soon ${rs(wc.cl)}`}`)],
    }
    const kpi = (icon: string, bg: string, fg: string, name: string, value: string, detail: string, click = '') => {
      const w = words[name]
      const label = w ? esc(w[0]) : name, sub = w ? w[1] : detail
      return `<div class="kpi-card${click ? ' clickable' : ''}${w && value === rs(0) ? ' nil' : ''}"${w ? ` title="${esc(name)}"` : ''}${click ? ` data-go="${click}" style="--hover:${fg}"` : ''}><div class="kpi-icon" style="background:${bg};color:${fg}">${icon}</div><div class="kpi-label">${label}</div><div class="kpi-value" style="color:${fg}">${value}</div>${sub}</div>`
    }
    const I = (d: string) => `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`
    const expItems = cur.opex.slice().sort((a: any, b: any) => b.amt - a.amt).slice(0, 6)
    const maxE = expItems[0]?.amt || 1
    const colors = ['#4f46e5', '#dc2626', '#d97706', '#059669', '#7c3aed', '#2563eb']
    const top = topItems(p, 5)
    return `${easy ? `${inShort(p, cur, deb)}<h2 class="part">How your business did</h2>` : ''}
    <div class="kpi-grid">
      ${kpi(I('<polyline points="3 17 9 11 13 15 21 7"/><polyline points="14 7 21 7 21 14"/>'), '#eef2ff', '#4f46e5', 'Revenue (period)', rs(cur.revenue), kpiDelta(cur.revenue, pr?.revenue) || '<div class="kpi-change muted">Sales and direct income</div>')}
      ${kpi(I('<circle cx="12" cy="12" r="8"/><path d="M12 7v10M9.5 9.5h4a1.5 1.5 0 010 3h-3a1.5 1.5 0 000 3h4"/>'), cur.gross >= 0 ? '#d1fae5' : '#fee2e2', cur.gross >= 0 ? '#059669' : '#dc2626', 'Gross profit', rs(cur.gross), `<div class="kpi-change ${cur.grossPct !== null && cur.grossPct >= 30 ? 'up' : 'down'}">${pct(cur.grossPct)} margin</div>${kpiDelta(cur.gross, pr?.gross)}`)}
      ${kpi(I(netUp ? '<polyline points="3 17 9 11 13 15 21 7"/>' : '<polyline points="3 7 9 13 13 9 21 17"/>'), netUp ? '#d1fae5' : '#fee2e2', netUp ? '#059669' : '#dc2626', netUp ? 'Net profit' : 'Net loss', rs(Math.abs(cur.net)), `<div class="kpi-change ${netUp ? 'up' : 'down'}">${pct(cur.netPct)} margin</div>${kpiDelta(cur.net, pr?.net)}`)}
    </div>
    ${easy ? '<h2 class="part">What is pending, and what you have</h2>' : ''}
    <div class="kpi-grid">
      ${kpi(I('<circle cx="9" cy="8" r="3.5"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6M18 8v6M15.5 10.5 18 8l2.5 2.5"/>'), '#fef3c7', '#d97706', 'Total debtors (receivable)', rs(deb.total), `<div class="kpi-change" style="color:#d97706">${deb.parties.length} outstanding customer${deb.parties.length === 1 ? '' : 's'} → View</div>`, 'debtors')}
      ${kpi(I('<circle cx="9" cy="8" r="3.5"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6M16 11h6"/>'), '#fee2e2', '#dc2626', 'Total creditors (payable)', rs(cred.total), `<div class="kpi-change" style="color:#dc2626">${cred.parties.length} outstanding supplier${cred.parties.length === 1 ? '' : 's'} → View</div>`, 'creditors')}
      ${kpi(I('<path d="M12 4v16M5 20h14M7 8l-3 6h6zM17 8l-3 6h6zM7 8h10"/>'), '#f3e8ff', '#7c3aed', 'Net working capital', rs(wc.wc), `<div class="kpi-change ${wc.wc >= 0 ? 'up' : 'down'}">Current assets ${rs(wc.ca)} less current liabilities ${rs(wc.cl)}</div>`)}
    </div>
    ${easy ? '<h2 class="part">See it in pictures</h2>' : ''}
    ${compareCard()}
    <div class="charts-grid">
      ${card('Revenue vs Expenses — Monthly Trend', badge('blue', `FY ${B.fy.label}`), `<div class="chart-body">${trendSvg()}</div>`)}
      ${card('P&L Breakdown', badge('green', 'Current period'), `<div class="chart-body center">${doughnutSvg(cur.net, Math.max(0, cur.gross - cur.net), `Net ${netUp ? 'profit' : 'loss'}`, netUp ? '#059669' : '#dc2626', rs(Math.abs(cur.net)), 'Operating expenses')}</div>`)}
    </div>
    <div class="two-col">
      ${card('Expense Breakdown', '', `<div class="chart-body">${expItems.length ? expItems.map((e: any, i: number) => `<div class="hbar"><div class="hbar-head"><span>${esc(e.name)}</span><span class="mono">₹${num(e.amt, 0)}</span></div><div class="hbar-track"><div class="hbar-fill" style="width:${Math.max(2, Math.round((e.amt / maxE) * 100))}%;background:${colors[i]}"></div></div></div>`).join('') : empty('No operating expenses in this period.')}</div>`)}
      ${card(`Top Sales by Item (${p.label})`, '', top.length ? `<table class="report-table"><thead><tr><th>Item</th><th class="amount">Qty</th><th class="amount">Revenue</th><th>Share</th></tr></thead><tbody>${top.map((t) => `<tr><td>${esc(t.item)}</td><td class="amount">${t.qty.toLocaleString('en-IN')}${t.unit ? ' ' + esc(t.unit) : ''}</td><td class="amount">₹${num(t.amt, 0)}</td><td><div class="share"><div class="share-track"><div style="width:${t.share}%"></div></div><span>${t.share.toFixed(0)}%</span></div></td></tr>`).join('')}</tbody></table>` : empty('No item-wise sales in this period.'))}
    </div>`
  }

  function topItems(p: Period, n = 1e9) {
    const map = new Map<string, any>()
    for (const it of B.items as any[]) {
      if (it.t !== 'sales' || !inPeriod(it.d, p)) continue
      const x = map.get(it.item) ?? { item: it.item, unit: it.unit, qty: 0, amt: 0, lines: 0 }
      x.qty += it.qty; x.amt += it.amt; x.lines++
      map.set(it.item, x)
    }
    const arr = [...map.values()].sort((a, b) => b.amt - a.amt)
    const total = arr.reduce((s, x) => s + x.amt, 0)
    arr.forEach((x) => { x.share = total ? (x.amt / total) * 100 : 0 })
    return arr.slice(0, n)
  }

  /** User login: profit or loss as one sum, step by step — sales, less costs, down to what is left. */
  function easyPL(p: Period, prior: Period | null, c: ReturnType<typeof pl>, r: ReturnType<typeof pl> | null) {
    // Whole rupees read easier; paise show only where there are some. The Excel file keeps plain numbers (data-x).
    const money = (v: number) => `${v < 0 ? '−' : ''}₹${num(v, v % 100 ? 2 : 0)}`
    const cell = (v: number, cls = '', shown = v) => `<td class="amount ${cls}" data-x="${amt(v)}">${money(shown)}</td>`
    // For a cost, less than before is the good news.
    const moved = (v: number, was: number, cost: boolean) => {
      if (!was || v === was || (v < 0) !== (was < 0)) return '<td class="change-col muted">—</td>'
      const up = v > was
      return `<td class="change-col"><span class="${up !== cost ? 'change-up' : 'change-dn'}">${up ? '▲' : '▼'} ${Math.abs(((v - was) / Math.abs(was)) * 100).toFixed(1)}%</span></td>`
    }
    // "Your loss" already says minus; beside an earlier period the sign is needed.
    const cells = (v: number, was: number, cost: boolean, end = false) => `${cell(v, '', end && !r ? Math.abs(v) : v)}${r ? `${cell(was, 'vs-col')}${moved(v, was, cost)}` : ''}`
    const step = (kind: string, name: string, hint: string, v: number, was: number, items: any[] = [], before: any[] = []) => {
      const cost = kind === 'less'
      // An account used only in the earlier period is still listed when comparing.
      const all = [...items, ...before.filter((b) => !items.some((i) => i.name === b.name)).map((b) => ({ name: b.name, amt: 0 }))]
      return `<tbody class="step ${kind}${v || was ? '' : ' nil'}"><tr class="step-head"><td data-x="${esc(name)}"><div><i aria-hidden="true"></i><span>${esc(name)}${hint ? `<small>${esc(hint)}</small>` : ''}</span></div></td>${cells(v, was, cost, kind.startsWith('end'))}</tr>${all.map((i) => `<tr class="step-item"><td>${esc(i.name)}</td>${cells(i.amt, before.find((b) => b.name === i.name)?.amt ?? 0, cost)}</tr>`).join('')}</tbody>`
    }
    const largest = (list: any[]) => list.slice().sort((a, b) => b.amt - a.amt)
    const left = (v: number | null, of: string) => (v === null || v < 0 ? '' : `₹${v.toFixed(0)} left from every ₹100 of ${of}`)
    return `<h2 class="print-title">Profit &amp; Loss Statement</h2><div class="report-area steps-box${r ? ' wide' : ''}"><table class="steps">
      <thead${r ? '' : ' class="quiet"'}><tr><th>Details</th><th class="amount">${esc(p.label)}</th>${r ? `<th class="amount">${esc(prior!.label)}</th><th class="amount">Change</th>` : ''}</tr></thead>
      ${step('start', 'Sales', 'What you sold', c.revenue, r?.revenue ?? 0, largest(c.directInc), r?.directInc)}
      ${step('less', 'Direct costs', 'What the goods or work cost you', c.cogsT, r?.cogsT ?? 0, c.cogs, r?.cogs)}
      ${step('sum', 'Profit before running costs', left(c.grossPct, 'sales'), c.gross, r?.gross ?? 0)}
      ${c.otherInc.length || r?.otherInc.length ? step('more', 'Other income', '', c.other, r?.other ?? 0, largest(c.otherInc), r?.otherInc) : ''}
      ${step('less', 'Running costs', 'Rent, salary, travel and others', c.opexT, r?.opexT ?? 0, largest(c.opex), r?.opex)}
      ${step(`end ${c.net > 0 ? 'good' : ''}`, c.net > 0 ? 'Your profit' : c.net < 0 ? 'Your loss' : 'No profit, no loss', left(c.netPct, 'income'), c.net, r?.net ?? 0)}
    </table></div>`
  }

  function viewPL() {
    const p = state.period, prior = state.compare ? priorOf(p) : null
    const c = pl(p), r = prior ? pl(prior) : null
    if (easy) return easyPL(p, prior, c, r)
    const extra = r ? 2 : 0, span = 2 + extra
    const find = (list: any[] | undefined, name: string) => list?.find((x) => x.name === name)?.amt ?? 0
    const row = (label: string, v: number, pv?: number) => `<tr class="indent-1"><td>${esc(label)}</td><td class="amount">${amt(v)}</td>${r ? `<td class="amount vs-col">${amt(pv ?? 0)}</td>${change(v, pv ?? 0)}` : ''}</tr>`
    const total = (label: string, v: number, pv?: number, cls = 'total-row') => `<tr class="${cls}"><td>${esc(label)}</td><td class="amount${v < 0 ? ' neg' : ''}">${amt(v)}</td>${r ? `<td class="amount">${amt(pv ?? 0)}</td>${change(v, pv ?? 0)}` : ''}</tr>`
    const section = (t: string) => `<tr class="section-hdr"><td colspan="${span}">${esc(t)}</td></tr>`
    const sub = (t: string) => `<tr class="sub-hdr"><td colspan="${span}">${esc(t)}</td></tr>`
    const lines = (list: any[], prevList?: any[]) => list.length ? list.map((x) => row(x.name, x.amt, prevList ? find(prevList, x.name) : undefined)).join('') : `<tr class="indent-1"><td colspan="${span}" class="muted">None in this period</td></tr>`
    const note = (t: string) => `<tr class="note-row"><td colspan="${span}">${t}</td></tr>`
    return reportArea('Profit & Loss Statement', `Period: ${esc(p.label)}${r ? ` · Compared with ${esc(prior!.label)}` : ''}`,
      `${r ? badge('blue', 'Comparison on') : ''}${badge(c.net >= 0 ? 'green' : 'red', `Net ${c.net >= 0 ? 'profit' : 'loss'}: ₹${num(c.net, 0)}`)}`,
      `<table class="report-table"><thead><tr><th style="width:52%">Particulars</th><th class="amount">${esc(p.label)}</th>${r ? `<th class="amount">${esc(prior!.label)}</th><th class="amount">Change</th>` : ''}</tr></thead><tbody>
      ${section('A. Income')}${sub('Direct income (sales)')}${lines(c.directInc, r?.directInc)}${total('Gross revenue', c.revenue, r?.revenue)}
      ${sub('Other income')}${lines(c.otherInc, r?.otherInc)}${total('Total income', c.totalIncome, r?.totalIncome)}
      ${section('B. Cost of goods sold')}${lines(c.cogs, r?.cogs)}${total('Total cost of goods sold', c.cogsT, r?.cogsT)}
      ${total('Gross profit', c.gross, r?.gross)}${note(`Gross margin: ${pct(c.grossPct)}${r ? ` · Prior: ${pct(r.grossPct)}` : ''}`)}
      ${section('C. Operating expenses')}${lines(c.opex, r?.opex)}${total('Total operating expenses', c.opexT, r?.opexT)}
      ${total('Net profit / (loss)', c.net, r?.net, 'grand-total')}${note(`Net margin: ${pct(c.netPct)}${r ? ` · Prior: ${pct(r.netPct)}` : ''}`)}
      </tbody></table>`)
  }

  function viewBS() {
    const p = state.period
    const byPrimary = (nat: string) => {
      const map = new Map<string, any[]>()
      for (const l of L) {
        if (l.pl || l.nat !== nat) continue
        const bal = closeAt(l, p) * (nat === 'assets' ? 1 : -1)
        if (!bal || (nat === 'assets' && l.p === 'Sundry Debtors' && bal < 0)) continue
        map.set(l.p, [...(map.get(l.p) ?? []), { name: l.n, amt: bal }])
      }
      return [...map.entries()].map(([g, ls]) => ({ g, ls, t: ls.reduce((s: number, x: any) => s + x.amt, 0) }))
    }
    const assets = byPrimary('assets'), liabs = byPrimary('liabilities')
    // Customers who paid ahead are owed that money until their sale is made.
    const ahead = L.filter((l) => !l.pl && l.nat === 'assets' && l.p === 'Sundry Debtors' && closeAt(l, p) < 0).map((l) => ({ name: l.n, amt: -closeAt(l, p) }))
    if (ahead.length) liabs.push({ g: 'Advances from customers', ls: ahead, t: ahead.reduce((s, x) => s + x.amt, 0) })
    const held = stockOf(p).close
    if (held) {
      const ca = assets.find((g) => g.g === 'Current Assets') ?? (assets.push({ g: 'Current Assets', ls: [], t: 0 }), assets[assets.length - 1])
      ca.ls.push({ name: 'Closing stock', amt: held }); ca.t += held
    }
    // P&L ledgers' balances (prior years' results and this year's to date) carried as one line.
    const plBal = -L.filter((l) => l.pl).reduce((s, l) => s + closeAt(l, p), 0) + held - (B.stock?.begin ?? 0)
    const ta = assets.reduce((s, g) => s + g.t, 0), tl = liabs.reduce((s, g) => s + g.t, 0) + plBal
    const diff = ta - tl
    const side = (title: string, groups: any[], total: number, extra = '') => `<table class="report-table"><thead><tr><th>${title}</th><th class="amount">Amount (₹)</th></tr></thead><tbody>
      ${groups.length ? groups.map((g) => `<tr class="section-hdr"><td>${esc(g.g)}</td><td class="amount">${amt(g.t)}</td></tr>${g.ls.map((x: any) => `<tr class="indent-1"><td>${esc(x.name)}</td><td class="amount">${amt(x.amt)}</td></tr>`).join('')}`).join('') : `<tr><td colspan="2" class="muted">No balances</td></tr>`}
      ${extra}<tr class="grand-total"><td>Total ${title.toLowerCase()}</td><td class="amount">${amt(total)}</td></tr></tbody></table>`
    return reportArea('Balance Sheet', `As at ${fmtDate(endDate(p))}`,
      Math.abs(diff) < 100 ? badge('green', '✓ Balanced') : badge('red', `⚠ Difference: ₹${num(diff)}`),
      `<div class="two-col pad">${side('Assets', assets, ta)}${side('Liabilities & equity', liabs, tl, `<tr class="section-hdr"><td>Profit &amp; Loss A/c</td><td class="amount">${amt(plBal)}</td></tr><tr class="indent-1"><td>${easy ? 'Up to this date, with earlier years' : 'Surplus to date (incl. prior periods)'}</td><td class="amount">${amt(plBal)}</td></tr>`)}</div>`)
  }

  function viewSales() {
    const p = state.period, prior = state.compare ? priorOf(p) : null
    const rows = topItems(p)
    const prev = prior ? topItems(prior) : null
    const total = rows.reduce((s, x) => s + x.amt, 0)
    if (!rows.length) return reportArea('Sales by Item', esc(p.label), '', empty('No item-wise sales in this period. Sales vouchers entered without stock items appear under Profit & Loss only.'))
    return reportArea('Sales by Item', `${esc(p.label)} · ${rows.length} item${rows.length === 1 ? '' : 's'}`, badge('green', `Total ₹${num(total, 0)}`),
      `<table class="report-table"><thead><tr><th>#</th><th>Item</th><th class="amount">Qty</th><th class="amount">Avg rate</th><th class="amount">Revenue</th><th>Share</th>${prev ? '<th class="amount">Prior</th><th class="amount">Change</th>' : ''}</tr></thead><tbody>
      ${rows.map((x, i) => { const pv = prev?.find((y) => y.item === x.item)?.amt ?? 0; return `<tr><td class="muted">${i + 1}</td><td><strong>${esc(x.item)}</strong></td><td class="amount">${x.qty.toLocaleString('en-IN')}${x.unit ? ' ' + esc(x.unit) : ''}</td><td class="amount">${x.qty ? num(x.amt / x.qty) : '—'}</td><td class="amount">${num(x.amt)}</td><td><div class="share"><div class="share-track"><div style="width:${x.share}%"></div></div><span>${x.share.toFixed(1)}%</span></div></td>${prev ? `<td class="amount vs-col">${amt(pv)}</td>${change(x.amt, pv)}` : ''}</tr>` }).join('')}
      <tr class="grand-total"><td></td><td>Total</td><td></td><td></td><td class="amount">${num(total)}</td><td></td>${prev ? '<td></td><td></td>' : ''}</tr></tbody></table>`)
  }

  function viewLedgers() {
    const p = state.period
    if (state.ledger !== null) return ledgerStatement(state.ledger, p)
    const q = state.search.toLowerCase()
    const rows = L.map((l, i) => ({ l, i, o: openAt(l, p), mv: move(l, p), c: closeAt(l, p) }))
      .filter((r) => (r.o || r.mv.dr || r.mv.cr) && (!q || r.l.n.toLowerCase().includes(q) || r.l.g.toLowerCase().includes(q)))
    const dc = (v: number) => (v === 0 ? '—' : `${num(v)} ${v > 0 ? 'Dr' : 'Cr'}`)
    return `<div class="toolbar"><input class="search" data-search placeholder="Search ledger or group…" value="${esc(state.search)}"></div>` +
      reportArea('Ledger Accounts', `${esc(p.label)} · ${rows.length} ledger${rows.length === 1 ? '' : 's'} with activity · click a ledger for its statement`, '',
        rows.length ? `<table class="report-table"><thead><tr><th>Ledger</th><th>Group</th><th class="amount">Opening</th><th class="amount">Debit</th><th class="amount">Credit</th><th class="amount">Closing</th></tr></thead><tbody>
        ${rows.map((r) => `<tr class="clickrow" data-ledger="${r.i}"><td><strong>${esc(r.l.n)}</strong></td><td><span class="tag">${esc(r.l.g)}</span></td><td class="amount">${dc(r.o)}</td><td class="amount">${amt(r.mv.dr)}</td><td class="amount">${amt(r.mv.cr)}</td><td class="amount"><strong>${dc(r.c)}</strong></td></tr>`).join('')}</tbody></table>` : empty('No ledger has a balance or movement in this period.'))
  }

  function ledgerStatement(li: number, p: Period) {
    const l = L[li]
    let bal = openAt(l, p)
    const rows: string[] = []
    for (const v of B.vouchers as any[]) {
      if (!inPeriod(v.d, p)) continue
      for (const ln of v.lines) {
        if (ln[0] !== li) continue
        bal += ln[1] - ln[2]
        const other = v.lines.filter((x: any) => x[0] !== li).map((x: any) => L[x[0]]?.n).filter(Boolean)
        rows.push(`<tr><td>${fmtDate(v.d)}</td><td class="mono small">${esc(v.no)}</td><td><span class="tag">${esc(v.tn)}</span></td><td>${esc(other[0] ?? v.party ?? '')}${other.length > 1 ? ` <span class="muted">+${other.length - 1}</span>` : ''}${v.nar ? `<div class="muted small">${esc(v.nar)}</div>` : ''}</td><td class="amount">${amt(ln[1])}</td><td class="amount">${amt(ln[2])}</td><td class="amount">${num(bal)} ${bal >= 0 ? 'Dr' : 'Cr'}</td></tr>`)
      }
    }
    const o = openAt(l, p)
    return `<div class="toolbar"><button class="btn btn-outline btn-sm" data-back>← All ledgers</button></div>` +
      reportArea(`${l.n}`, `${esc(l.g)} · ${esc(p.label)}`, badge('blue', `Closing ${num(closeAt(l, p))} ${closeAt(l, p) >= 0 ? 'Dr' : 'Cr'}`),
        `<table class="report-table"><thead><tr><th>Date</th><th>Voucher</th><th>Type</th><th>Particulars</th><th class="amount">Debit</th><th class="amount">Credit</th><th class="amount">Balance</th></tr></thead><tbody>
        <tr class="sub-hdr"><td colspan="6">Opening balance</td><td class="amount">${num(o)} ${o >= 0 ? 'Dr' : 'Cr'}</td></tr>
        ${rows.join('') || `<tr><td colspan="7" class="muted">No entries in this period.</td></tr>`}
        <tr class="grand-total"><td colspan="6">Closing balance</td><td class="amount">${num(bal)} ${bal >= 0 ? 'Dr' : 'Cr'}</td></tr></tbody></table>`)
  }

  function viewTrial() {
    const p = state.period
    const rows = L.map((l) => ({ l, c: closeAt(l, p) })).filter((r) => r.c !== 0)
    const dr = rows.reduce((s, r) => s + Math.max(0, r.c), 0), cr = rows.reduce((s, r) => s + Math.max(0, -r.c), 0)
    const ok = Math.abs(dr - cr) < 100
    return reportArea('Trial Balance', `As at ${fmtDate(endDate(p))} · ${rows.length} ledger${rows.length === 1 ? '' : 's'}`, ok ? badge('green', '✓ Debits equal credits') : badge('red', `⚠ Difference ₹${num(dr - cr)}`),
      rows.length ? `<table class="report-table"><thead><tr><th>Ledger</th><th>Group</th><th class="amount">Debit (₹)</th><th class="amount">Credit (₹)</th></tr></thead><tbody>
      ${rows.sort((a, b) => a.l.p.localeCompare(b.l.p) || a.l.n.localeCompare(b.l.n)).map((r) => `<tr><td>${esc(r.l.n)}</td><td><span class="tag">${esc(r.l.g)}</span></td><td class="amount">${r.c > 0 ? num(r.c) : ''}</td><td class="amount">${r.c < 0 ? num(r.c) : ''}</td></tr>`).join('')}
      <tr class="grand-total"><td colspan="2">Total</td><td class="amount">${num(dr)}</td><td class="amount">${num(cr)}</td></tr></tbody></table>` : empty('No balances yet.'))
  }

  function viewBank() {
    const p = state.period, asOf = endDate(p)
    if (!(B.bank as any[]).length) return reportArea('Bank Reconciliation', esc(p.label), '', empty('No bank ledger has entries in this financial year.'))
    return (B.bank as any[]).map((b) => {
      const l = L[b.l]
      const book = closeAt(l, p)
      const rows = b.rows.filter((r: any) => r.d <= asOf)
      const uncleared = rows.filter((r: any) => !r.cleared || r.cleared > asOf)
      const depNotCleared = uncleared.reduce((s: number, r: any) => s + r.dr, 0)
      const chqNotPresented = uncleared.reduce((s: number, r: any) => s + r.cr, 0)
      // In the bank statement, not in the books yet.
      const lines = (b.lines ?? []).filter((r: any) => r.d <= asOf)
      const linesIn = lines.reduce((s: number, r: any) => s + r.dr, 0)
      const linesOut = lines.reduce((s: number, r: any) => s + r.cr, 0)
      const bankBal = book - depNotCleared + chqNotPresented + linesIn - linesOut
      const all = [...rows, ...lines.map((r: any) => ({ ...r, no: '—', cleared: r.d, missing: true }))].filter((r: any) => inPeriod(r.d, p)).sort((x: any, y: any) => (x.d < y.d ? -1 : x.d > y.d ? 1 : 0))
      // User login: all rows, or only the ones that are / are not in both the books and the bank.
      const inBoth = (r: any) => Boolean(!r.missing && r.cleared && r.cleared <= asOf)
      const matched = all.filter(inBoth), unmatched = all.filter((r: any) => !inBoth(r))
      const inP = state.bank === 'matched' ? matched : state.bank === 'unmatched' ? unmatched : all
      const pick = easy && all.length ? `<div class="period-switcher no-print" role="group" aria-label="Rows to show" style="width:fit-content;margin:0 18px 14px">${[['', 'All', all], ['matched', 'Matched', matched], ['unmatched', 'Unmatched', unmatched]]
        .map(([k, name, list]: any) => `<button type="button" class="ps-btn${state.bank === k ? ' active' : ''}" data-bank="${k}" aria-pressed="${state.bank === k}">${name} (${list.length})</button>`).join('')}</div>` : ''
      const only = state.bank === 'matched' ? ' · Matched only' : state.bank === 'unmatched' ? ' · Unmatched only' : ''
      const what = lines.every((r: any) => r.cr) ? 'payment' : lines.every((r: any) => r.dr) ? 'receipt' : 'entry'
      const missing = `${lines.length} bank ${lines.length === 1 ? what : what === 'entry' ? 'entries' : `${what}s`} not in books`
      const status = [lines.length ? badge('amber', missing) : '', uncleared.length ? badge('amber', `${uncleared.length} uncleared`) : ''].filter(Boolean).join(' ') || badge('green', '✓ All cleared')
      // The bank, its balances and the column names stay in view while the rows scroll (see .recon in the styles).
      return `<div class="report-area recon"><div class="recon-top">${reportHeader(l.n, `Reconciliation as at ${fmtDate(asOf)}${only}`, status)}
        <div class="three-col pad"${lines.length ? ' style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr))"' : ''}>
          <div class="stat"><div class="stat-l">Balance as per books</div><div class="stat-v">${num(book)} ${book >= 0 ? 'Dr' : 'Cr'}</div></div>
          <div class="stat"><div class="stat-l">Less: deposits not yet cleared · Add: payments not yet presented</div><div class="stat-v">−${num(depNotCleared)} / +${num(chqNotPresented)}</div></div>
          ${lines.length ? `<div class="stat"><div class="stat-l">In the bank, not in books yet</div><div class="stat-v">${[linesIn ? `+${num(linesIn)}` : '', linesOut ? `−${num(linesOut)}` : ''].filter(Boolean).join(' / ')}</div></div>` : ''}
          <div class="stat"><div class="stat-l">Expected balance as per bank</div><div class="stat-v" style="color:#4f46e5">${num(bankBal)}</div></div>
        </div>${pick}</div>
        <table class="report-table"><thead><tr><th>Date</th><th>Voucher</th><th>Particulars</th><th class="amount">Deposit</th><th class="amount">Withdrawal</th><th>Bank date</th><th>Status</th></tr></thead><tbody>
        ${inP.length ? inP.map((r: any) => `<tr><td>${fmtDate(r.d)}</td><td class="mono small">${esc(r.no)}</td><td>${esc(r.part)}</td><td class="amount pos">${amt(r.dr)}</td><td class="amount neg">${amt(r.cr)}</td><td>${fmtDate(r.cleared)}</td><td>${r.missing ? badge('amber', 'Not in books') : r.cleared && r.cleared <= asOf ? badge('green', 'Cleared') : badge('amber', 'Uncleared')}</td></tr>`).join('') : `<tr><td colspan="7" class="muted">${all.length ? `No ${state.bank} entries in this period.` : 'No bank entries in this period.'}</td></tr>`}
        </tbody></table></div>`
    }).join('')
  }

  function viewSide(side: 'receivable' | 'payable') {
    const p = state.period, asOf = endDate(p)
    const o = outstanding(side, asOf)
    const debt = side === 'receivable'
    const col = debt ? '#d97706' : '#dc2626'
    const who = debt ? 'customer' : 'supplier'
    const summary = card(`${debt ? 'Debtor' : 'Creditor'} Summary`, '', `<div class="chart-body">${[
      ['Total outstanding', `₹${num(o.total, 0)}`, col], [`Total ${who}s`, String(o.parties.length), '#4f46e5'], [`Avg per ${who}`, `₹${num(o.parties.length ? o.total / o.parties.length : 0, 0)}`, '#6b7280'],
    ].map(([a, b, c]) => `<div class="kv"><span>${a}</span><strong style="color:${c}">${b}</strong></div>`).join('')}</div>`)
    const billTotal = Math.max(1, o.buckets.reduce((s, b) => s + b.amount, 0))
    const ageing = card('Ageing Analysis', '', `<div class="chart-body">${o.buckets.map((b) => `<div class="age${b.label.startsWith('>') && b.amount ? ' age-attn' : ''}"><div class="age-head"><strong>${b.label}</strong><span style="color:${b.color}">₹${num(b.amount, 0)}</span></div><div class="hbar-track"><div class="hbar-fill" style="width:${(b.amount / billTotal) * 100}%;background:${b.color}"></div></div><div class="age-count">${b.count} bill${b.count === 1 ? '' : 's'}</div></div>`).join('')}<div class="muted small">Age counted from the due date (or bill date) to ${fmtDate(asOf)}.</div></div>`)
    const table = o.parties.length ? `<table class="report-table"><thead><tr><th>#</th><th>${debt ? 'Customer' : 'Supplier'}</th><th class="amount">Billed</th><th class="amount">${debt ? 'Received' : 'Paid'}</th><th class="amount">Outstanding</th><th>Bills</th><th>Last bill</th><th>Status</th></tr></thead><tbody>
      ${o.parties.map((x, i) => `<tr${(x.oldest ?? 0) > 90 ? ' class="attention"' : ''}><td class="muted">${i + 1}</td><td><strong>${esc(x.name)}</strong></td><td class="amount">${amt(x.billed)}</td><td class="amount pos">${amt(x.settled)}</td><td class="amount" style="color:${col};font-weight:700">${num(x.outstanding)}</td><td>${x.bills.length || '—'}</td><td class="muted small">${fmtDate(x.last)}</td><td>${ageBadge(x.oldest)}</td></tr>`).join('')}
      <tr class="grand-total"><td></td><td>Total</td><td></td><td></td><td class="amount">${num(o.total)}</td><td colspan="3"></td></tr></tbody></table>` : empty(`Nothing outstanding from ${who}s as at ${fmtDate(asOf)}.`)
    const breakup = o.bills.length ? `<div class="breakup ${debt ? '' : 'breakup-red'}"><strong>${debt ? 'Invoice' : 'Bill'}-wise breakup</strong><table class="report-table"><thead><tr><th>${debt ? 'Invoice' : 'Bill'} no</th><th>${debt ? 'Customer' : 'Supplier'}</th><th>Date</th><th>Due</th><th class="amount">Amount</th><th class="amount">Outstanding</th><th>Age</th></tr></thead><tbody>
      ${o.bills.map((b) => `<tr><td class="mono small" style="color:${debt ? '#4f46e5' : '#dc2626'}">${esc(b.ref)}</td><td>${esc(b.party)}</td><td class="small">${fmtDate(b.d)}</td><td class="small">${fmtDate(b.due)}</td><td class="amount">${num(b.amt)}</td><td class="amount" style="color:${col};font-weight:600">${num(b.pending)}</td><td>${badge(b.age > 90 ? 'red' : b.age > 60 ? 'amber' : b.age > 30 ? 'blue' : 'green', b.age > 0 ? `${b.age}d` : 'Not due')}</td></tr>`).join('')}</tbody></table></div>` : ''
    return `<div class="side-grid"><div>${summary}${ageing}</div>${reportArea(debt ? 'Debtors Outstanding Ledger' : 'Creditors Outstanding Ledger', `As at ${fmtDate(asOf)} · ${o.parties.length} ${who}${o.parties.length === 1 ? '' : 's'} · Total ${side}: ₹${num(o.total, 0)}`, badge(debt ? 'amber' : 'red', `Amounts ${debt ? 'receivable' : 'payable'}`), table + breakup)}</div>`
  }

  function viewJournal() {
    const p = state.period
    const q = state.search.toLowerCase()
    const types = [...new Set((B.vouchers as any[]).map((v) => v.tn))].sort()
    const rows = (B.vouchers as any[]).filter((v) => inPeriod(v.d, p) && (!state.vtype || v.tn === state.vtype) &&
      (!q || v.no.toLowerCase().includes(q) || (v.party ?? '').toLowerCase().includes(q) || (v.nar ?? '').toLowerCase().includes(q)))
    const total = rows.reduce((s, v) => s + v.amt, 0)
    return `<div class="toolbar"><select class="select" data-vtype><option value="">All voucher types</option>${types.map((t) => `<option${t === state.vtype ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select><input class="search" data-search placeholder="Search voucher no, party or narration…" value="${esc(state.search)}"></div>` +
      reportArea('Journal Entries', `${esc(p.label)} · ${rows.length} voucher${rows.length === 1 ? '' : 's'}${B.vouchersTruncated ? ' · the file carries the latest vouchers only' : ''}`, badge('blue', `Total ₹${num(total, 0)}`),
        rows.length ? `<table class="report-table ledger-table"><thead><tr><th>Date</th><th>Voucher</th><th>Type</th><th>Ledger</th><th class="amount">Debit</th><th class="amount">Credit</th></tr></thead><tbody>
        ${rows.map((v) => `<tr class="sub-hdr"><td>${fmtDate(v.d)}</td><td class="mono">${esc(v.no)}</td><td>${esc(v.tn)}</td><td colspan="3">${esc(v.party ?? '')}${v.nar ? ` <span class="muted small">— ${esc(v.nar)}</span>` : ''}</td></tr>${v.lines.map((ln: any) => `<tr class="indent-2"><td></td><td></td><td></td><td>${esc(L[ln[0]]?.n ?? '')}</td><td class="amount">${ln[1] ? num(ln[1]) : ''}</td><td class="amount">${ln[2] ? num(ln[2]) : ''}</td></tr>`).join('')}`).join('')}
        </tbody></table>` : empty('No vouchers match in this period.'))
  }

  function viewRegister(t: 'sales' | 'purchase') {
    const p = state.period
    const rows = (B.regs as any[]).filter((r) => r.t === t && inPeriod(r.d, p))
    const sum = (k: string) => rows.reduce((s, r) => s + r[k], 0)
    const title = t === 'sales' ? 'Sales Register' : 'Purchase Register'
    return reportArea(title, `${esc(p.label)} · ${rows.length} voucher${rows.length === 1 ? '' : 's'}`, badge(t === 'sales' ? 'green' : 'amber', `Total ₹${num(sum('total'), 0)}`),
      rows.length ? `<table class="report-table"><thead><tr><th>Date</th><th>${t === 'sales' ? 'Invoice' : 'Bill'} no</th><th>${t === 'sales' ? 'Customer' : 'Supplier'}</th><th>GSTIN</th><th class="amount">Taxable</th><th class="amount">CGST</th><th class="amount">SGST</th><th class="amount">IGST</th><th class="amount">Total</th></tr></thead><tbody>
      ${rows.map((r) => `<tr><td class="small">${fmtDate(r.d)}</td><td class="mono small">${esc(r.no)}</td><td>${esc(r.party ?? '—')}</td><td class="mono small muted">${esc(r.gstin ?? '—')}</td><td class="amount">${amt(r.taxable)}</td><td class="amount">${amt(r.cgst)}</td><td class="amount">${amt(r.sgst)}</td><td class="amount">${amt(r.igst)}</td><td class="amount"><strong>${num(r.total)}</strong></td></tr>`).join('')}
      <tr class="grand-total"><td colspan="4">Total</td><td class="amount">${num(sum('taxable'))}</td><td class="amount">${num(sum('cgst'))}</td><td class="amount">${num(sum('sgst'))}</td><td class="amount">${num(sum('igst'))}</td><td class="amount">${num(sum('total'))}</td></tr></tbody></table>` : empty(`No ${t} vouchers in this period.`))
  }

  // ── shell ────────────────────────────────────────────────────────────────
  const TITLES: Record<string, string> = {
    dashboard: 'Overview Dashboard', compare: 'Comparison', pl: 'Profit & Loss', bs: 'Balance Sheet', sales: 'Sales by Item', ledger: 'Ledger Accounts', trial: 'Trial Balance',
    bank: 'Bank Reconciliation', debtors: 'Debtors Ledger', creditors: 'Creditors Ledger', journal: 'Journal Entries', salesreg: 'Sales Register', purchases: 'Purchase Register',
  }
  // User login: page names, one line on what each page tells, and everyday words for the labels.
  // The accounting name stays beside the plain one, so the reader and their auditor speak of the same thing.
  const PAGES: Record<string, [title: string, help: string]> = {
    dashboard: ['Overview', ''],
    compare: ['Compare months', 'See if this period went better or worse than earlier ones. Green means better, red means worse. Tick what you want to compare.'],
    pl: ['Profit or loss', ''],
    bs: ['What you own and owe', 'Left: what the business has (bank, cash, stock, money to come). Right: where that money came from (loans, dues, your own money, profit). Both totals should be the same.'],
    sales: ['What sold most', 'Each item you sold, how many, and how much it brought in.'],
    ledger: ['All accounts', 'Every account in your books. Click a name to see each entry in it. Dr = money you have, spent or will get. Cr = money you earned, put in or have to pay.'],
    trial: ['Trial balance', 'The balance of every account in one list, mostly used by your auditor. The two totals should be the same.'],
    bank: ['Bank check', 'Checks your books against your bank statement. Green rows are in both. Amber rows are in only one of them so far.'],
    debtors: ['Receivables', 'Customers who have to pay you: who has not paid you yet, how much, and for how many days.'],
    creditors: ['Payables', 'Suppliers you have to pay: whom you have not paid yet, how much, and for how many days.'],
    journal: ['All entries', 'Every entry in your books by date, mostly used by your auditor. Search by name or number.'],
    salesreg: ['Sales bills', 'Every sales bill in this period with its GST.'],
    purchases: ['Purchase bills', 'Every purchase bill in this period with its GST.'],
  }
  const WORDS: Record<string, string> = {
    'Revenue vs Expenses — Monthly Trend': 'Income and expenses, month by month', 'P&L Breakdown': 'Profit and running costs', 'Expense Breakdown': 'What you spent most on',
    'Operating expenses': 'Running costs', 'Current period': 'This period', 'Revenue': 'Sales', 'Share': 'Part of total',
    'Profit & Loss Statement': 'Profit or loss (Profit & Loss)', 'A. Income': 'A. Your income', 'Direct income (sales)': 'Sales', 'Gross revenue': 'Total sales',
    'B. Cost of goods sold': 'B. Direct costs: what the goods or work cost you', 'Total cost of goods sold': 'Total direct costs', 'Gross profit': 'Profit before running costs (Gross profit)',
    'C. Operating expenses': 'C. Running costs: rent, salary, travel and others', 'Total operating expenses': 'Total running costs', 'Net profit / (loss)': 'Final profit / (loss)',
    'Balance Sheet': 'What you own and owe (Balance Sheet)', 'Assets': 'What you have (Assets)', 'Liabilities & equity': 'Where it came from (Liabilities & equity)',
    'Total assets': 'Total of what you have', 'Total liabilities & equity': 'Total of where it came from', 'Profit & Loss A/c': 'Profit or loss so far',
    'Sundry Debtors': 'Customers (Sundry Debtors)', 'Sundry Creditors': 'Suppliers (Sundry Creditors)', 'Duties & Taxes': 'GST and other taxes (Duties & Taxes)', 'Capital Account': 'Your own money (Capital Account)',
    'Cash-in-Hand': 'Cash (Cash-in-Hand)', 'Fixed Assets': 'Things you use for long (Fixed Assets)', 'Current Assets': 'Money and dues to come (Current Assets)', 'Current Liabilities': 'To be paid soon (Current Liabilities)',
    'Indirect Expenses': 'Running costs (Indirect Expenses)', 'Direct Expenses': 'Direct costs (Direct Expenses)', 'Purchase Accounts': 'Purchases (Purchase Accounts)', 'Sales Accounts': 'Sales (Sales Accounts)', 'Indirect Incomes': 'Other income (Indirect Incomes)',
    'Sales by Item': 'What sold most', 'Avg rate': 'Average price', 'Qty': 'How many', 'Prior': 'Before',
    'Ledger Accounts': 'All accounts (Ledger Accounts)', 'Ledger': 'Account', 'Group': 'Kind', 'Opening': 'At start', 'Closing': 'At end', 'Debit': 'Debit (Dr)', 'Credit': 'Credit (Cr)',
    'Opening balance': 'Balance at start', 'Closing balance': 'Balance at end', 'Particulars': 'Details', 'Voucher': 'Entry no',
    'Balance as per books': 'Balance in your books', 'Less: deposits not yet cleared · Add: payments not yet presented': 'In your books, not in the bank yet (money in / money out)',
    'In the bank, not in books yet': 'In the bank, not in your books yet', 'Expected balance as per bank': 'What the bank should show', 'Deposit': 'Money in', 'Withdrawal': 'Money out', 'Bank date': 'Date in bank',
    'Not in books': 'Not in your books yet', 'Cleared': 'In both', 'Uncleared': 'Not in bank yet', '✓ All cleared': '✓ Everything matches', '✓ Balanced': '✓ Both sides match', '✓ Debits equal credits': '✓ Both totals match',
    'Debtor Summary': 'Total to come', 'Creditor Summary': 'Total to pay', 'Total outstanding': 'Still pending', 'Avg per customer': 'Average per customer', 'Avg per supplier': 'Average per supplier',
    'Ageing Analysis': 'How long it is pending', 'Debtors Outstanding Ledger': 'Receivables (customers who have to pay you)', 'Creditors Outstanding Ledger': 'Payables (suppliers you have to pay)', 'Outstanding': 'Still pending', 'Due': 'Pay by', 'Age': 'Pending for',
    'On account': 'No bill linked', 'Invoice-wise breakup': 'Bill by bill', 'Bill-wise breakup': 'Bill by bill', 'Invoice no': 'Bill no',
    'Journal Entries': 'All entries (Journal Entries)', 'Sales Register': 'Sales bills (Sales Register)', 'Purchase Register': 'Purchase bills (Purchase Register)', 'Taxable': 'Before GST',
  }
  const LABELS = 'th,.kpi-label,.chart-title,.report-title,.stat-l,.section-hdr td,.sub-hdr td,.total-row td,.grand-total td,.tag,.badge,.legend span,.kv span,.breakup>strong'
  /** The app's own colours: its blue for the indigo, softer green and red. */
  const COLOURS: Record<string, string> = { '#4f46e5': '#1f4fd1', '#7c3aed': '#5b4bc4', '#10b981': '#22a06b', '#059669': '#1f7a45', '#dc2626': '#c9372c', '#d97706': '#a76b12', '#eef2ff': '#e1eafd', '#1a1a2e': '#0f1a33' }
  const inAppColours = (html: string) => html.replace(/(fill|stroke|stop-color)="(#[0-9a-f]{6})"|((?:background|color|--hover):)(#[0-9a-f]{6})/g,
    (all, attr, a, prop, b) => (attr ? `${attr}="${COLOURS[a] ?? a}"` : prop ? `${prop}${COLOURS[b] ?? b}` : all))
  /** Only headings and labels are reworded; names, notes and figures from the books stay as they are. */
  function plainWords(root: any) {
    root.querySelectorAll(LABELS).forEach((el: any) => {
      // An opened account's own name, and the entry lines of All entries, come from the books.
      if ((state.ledger !== null && el.classList.contains('report-title')) || (state.view === 'journal' && el.closest('.sub-hdr'))) return
      el.childNodes.forEach((n: any) => {
        if (n.nodeType !== 3) return
        const was = n.nodeValue.trim()
        const now = Object.prototype.hasOwnProperty.call(WORDS, was) ? WORDS[was]
          : was.replace(/^Top Sales by Item/, 'What sold most').replace(/^(\d+) uncleared$/, '$1 not in bank yet')
        if (now !== was) n.nodeValue = now
      })
    })
    let help = PAGES[state.view][1]
    // The two sides differ only by the opening balances: say so, instead of leaving a red mark unexplained.
    const opening = L.reduce((s, l) => s + l.ob, 0), differ = L.reduce((s, l) => s + closeAt(l, state.period), 0)
    if ((state.view === 'bs' || state.view === 'trial') && Math.abs(opening) >= 100 && Math.abs(differ - opening) < 100) {
      help += ` The difference of ₹${num(opening)} is the balance the books started with: where that money came from is not entered yet. Your entries themselves match.`
    }
    if (help) root.insertAdjacentHTML('afterbegin', `<p class="page-help">${esc(help)}</p>`)
  }
  const $ = (sel: string) => doc.querySelector(sel)

  function render() {
    if (win.parent !== win) win.parent.postMessage({ reportAt: [state.view, state.mode, state.period.key, state.ledger ?? '', state.bank].join('~') }, '*')
    const content = $('#main-content')
    const focused = doc.activeElement && doc.activeElement.id
    const tip = $('.tip')
    if (tip) tip.style.display = 'none'
    try {
      const v = state.view
      const html = v === 'dashboard' ? viewDashboard() : v === 'compare' ? viewCompare() : v === 'pl' ? viewPL() : v === 'bs' ? viewBS() : v === 'sales' ? viewSales()
        : v === 'ledger' ? viewLedgers() : v === 'trial' ? viewTrial() : v === 'bank' ? viewBank() : v === 'debtors' ? viewSide('receivable')
        : v === 'creditors' ? viewSide('payable') : v === 'journal' ? viewJournal() : v === 'salesreg' ? viewRegister('sales') : viewRegister('purchase')
      content.innerHTML = easy ? inAppColours(html) : html
      if (easy) plainWords(content)
    } catch (e: any) {
      content.innerHTML = `<div class="empty error">This view could not be drawn: ${esc(e && e.message)}</div>`
    }
    $('#page-title').textContent = easy ? PAGES[state.view][0] : TITLES[state.view]
    doc.querySelectorAll('.nav-item').forEach((el: any) => el.classList.toggle('active', el.dataset.view === state.view))
    // User login: moving to a page opens the menu group it sits in; a group closed by hand stays closed.
    if (easy && state.navView !== state.view) {
      state.navView = state.view
      const fold = $('.nav-item.active')?.closest('details')
      if (fold) fold.open = true
    }
    doc.querySelectorAll('.ps-btn[data-mode]').forEach((el: any) => el.classList.toggle('active', el.dataset.mode === state.mode))
    const sel = $('#period-select')
    sel.innerHTML = periodsFor(state.mode).map((p) => `<option value="${esc(p.key)}"${p.key === state.period.key ? ' selected' : ''}>${esc(p.label)}</option>`).join('')
    const prior = priorOf(state.period)
    const cmp = $('#compare-toggle')
    cmp.disabled = !prior
    // The Comparison view picks its own periods to set against.
    $('#compare-wrap').style.display = state.view === 'compare' ? 'none' : ''
    cmp.checked = state.compare && Boolean(prior)
    $('#compare-wrap').title = prior ? `Compare with ${prior.label}` : 'No earlier period in this file to compare with'
    $('#print-period').textContent = state.period.label
    const again = focused && doc.getElementById(focused)
    if (again && again !== doc.activeElement) again.focus()
    const search = $('[data-search]')
    if (search && state.focusSearch) { search.focus(); search.setSelectionRange(search.value.length, search.value.length); state.focusSearch = false }
  }

  doc.addEventListener('click', (e: any) => {
    const t = e.target.closest('[data-view],[data-go],[data-mode],[data-ledger],[data-back],[data-bank],[data-action]')
    if (!t) return
    if (t.dataset.view || t.dataset.go) { state.view = t.dataset.view || t.dataset.go; state.ledger = null; state.search = ''; state.vtype = ''; state.bank = ''; if (state.view === 'compare') openCompare(); $('.sidebar').classList.remove('open') }
    else if (t.dataset.mode) { state.mode = t.dataset.mode; const list = periodsFor(state.mode); state.period = (state.view === 'compare' ? list.filter((p) => p.start <= Math.min(lastMonth - H, state.period.end) && p.end >= state.period.start).pop() : undefined) ?? list.find((p) => p.start <= state.period.end && p.end >= state.period.start) ?? list[0] }
    else if (t.dataset.ledger !== undefined) { state.ledger = Number(t.dataset.ledger) }
    else if (t.dataset.back !== undefined) { state.ledger = null }
    else if (t.dataset.bank !== undefined) { state.bank = t.dataset.bank }
    else if (t.dataset.action === 'print' || t.dataset.action === 'pdf') { win.print(); return }
    else if (t.dataset.action === 'export') { exportCsv(); return }
    else if (t.dataset.action === 'share') { share(); return }
    else if (t.dataset.action === 'menu') { $('.sidebar').classList.toggle('open'); return }
    render()
    $('.main').scrollTop = 0
  })
  doc.addEventListener('change', (e: any) => {
    if (e.target.id === 'period-select') { state.period = periodsFor(state.mode).find((p) => p.key === e.target.value) ?? state.period; render() }
    else if (e.target.id === 'compare-toggle') { state.compare = e.target.checked; render() }
    else if (e.target.dataset.vtype !== undefined) { state.vtype = e.target.value; render() }
    else if (e.target.dataset.cmp) { state.cmp.on[e.target.dataset.cmp] = e.target.checked; render() }
    else if (e.target.dataset.fig) {
      const figs: string[] = state.cmp.figs
      // Kept in the list's own order; the last one ticked stays, so the chart is never blank.
      const next = FIGS.map((f) => f.key).filter((k) => (k === e.target.dataset.fig ? e.target.checked : figs.includes(k)))
      if (next.length) state.cmp.figs = next
      else toast('Keep at least one figure ticked.')
      render()
    } else if (e.target.dataset.cmpset) {
      const k = e.target.dataset.cmpset
      state.cmp[k] = k === 'from' || k === 'to' ? Number(e.target.value) : e.target.value
      render()
    }
  })
  doc.addEventListener('input', (e: any) => {
    if (e.target.dataset.search !== undefined) { state.search = e.target.value; state.focusSearch = true; render() }
  })

  // Chart tooltip: any mark carrying data-tip (one line per "|") shows it on hover or tap.
  doc.addEventListener('pointermove', showTip)
  doc.addEventListener('pointerdown', showTip)
  function showTip(e: any) {
    const t = e.target.closest && e.target.closest('[data-tip]')
    let el = $('.tip')
    if (!t) { if (el) el.style.display = 'none'; return }
    if (!el) { el = doc.createElement('div'); el.className = 'tip'; doc.body.appendChild(el) }
    el.textContent = t.dataset.tip.split('|').join('\n')
    el.style.display = 'block'
    el.style.left = `${Math.max(8, Math.min(e.clientX + 14, win.innerWidth - el.offsetWidth - 8))}px`
    el.style.top = `${Math.max(8, e.clientY - el.offsetHeight - 12)}px`
  }

  function exportCsv() {
    const tables = doc.querySelectorAll('#main-content table')
    if (!tables.length) { toast('Nothing to export on this view.'); return }
    const lines: string[] = [`"${B.company.name}","${TITLES[state.view]}","${state.period.label}"`, '']
    tables.forEach((tb: any) => {
      tb.querySelectorAll('tr').forEach((tr: any) => {
        lines.push([...tr.querySelectorAll('th,td')].map((c: any) => `"${(c.dataset.x ?? c.innerText).replace(/\s+/g, ' ').trim().replace(/"/g, '""')}"`).join(','))
      })
      lines.push('')
    })
    const blob = new win.Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' })
    const a = doc.createElement('a')
    a.href = win.URL.createObjectURL(blob)
    a.download = `${B.company.name.replace(/[^\w-]+/g, '_')}-${TITLES[state.view].replace(/[^\w]+/g, '_')}-${state.period.key}.csv`
    doc.body.appendChild(a); a.click(); a.remove()
    toast('CSV downloaded — opens in Excel.')
  }

  function share() {
    const c = pl(state.period)
    const d = outstanding('receivable', endDate(state.period))
    const text = `${B.company.name} — ${state.period.label}\nRevenue ₹${num(c.revenue, 0)} · Gross profit ₹${num(c.gross, 0)} (${pct(c.grossPct)}) · Net ${c.net >= 0 ? 'profit' : 'loss'} ₹${num(c.net, 0)}\nReceivables ₹${num(d.total, 0)} from ${d.parties.length} customer${d.parties.length === 1 ? '' : 's'}\n— ${B.firm.preparedBy}`
    if (win.navigator.share) { win.navigator.share({ title: `${B.company.name} — financial summary`, text }).catch(() => undefined); return }
    if (win.navigator.clipboard) win.navigator.clipboard.writeText(text).then(() => toast('Summary copied — paste it into WhatsApp.'), () => toast('Could not copy the summary.'))
    else toast('Sharing is not available in this browser.')
  }

  let toastTimer: any = null
  function toast(msg: string) {
    let el = $('.toast')
    if (!el) { el = doc.createElement('div'); el.className = 'toast'; doc.body.appendChild(el) }
    el.textContent = msg
    el.style.display = 'flex'
    win.clearTimeout(toastTimer)
    toastTimer = win.setTimeout(() => { el.style.display = 'none' }, 2600)
  }

  // "#pl", "#debtors"… opens that report directly.
  // (With "~yearly~FY" after it, the period too: how the User login's page opens it again where the reader was.)
  const [fromHash = '', hashMode = '', hashPeriod = '', hashLedger = '', hashBank = ''] = decodeURIComponent(String(win.location.hash || '').slice(1)).split('~')
  const hashAt = periodsFor(hashMode).find((p) => p.key === hashPeriod)
  if (hashAt) { state.mode = hashMode; state.period = hashAt }
  if (hashLedger) state.ledger = hashLedger
  if (hashBank === 'matched' || hashBank === 'unmatched') state.bank = hashBank
  if (TITLES[fromHash]) state.view = fromHash
  if (state.view === 'compare') openCompare()
  // Any error still gets a visible message instead of a blank page.
  // Where the parts that stay in view stop: under the top bar, whose height follows the window (it wraps when narrow).
  const placeFrozen = () => {
    const bar = $('.topbar')
    if (!bar) return
    $('.main').style.setProperty('--bar', `${bar.offsetHeight}px`)
    doc.querySelectorAll('.recon').forEach((r: any) => r.style.setProperty('--top', `${r.querySelector('.recon-top').offsetHeight}px`))
  }
  if (win.ResizeObserver) { const ro = new win.ResizeObserver(placeFrozen); ro.observe($('.topbar')); ro.observe($('#main-content')) }
  win.addEventListener('error', (e: any) => { const c = $('#main-content'); if (c && !c.innerHTML) c.innerHTML = `<div class="empty error">Something went wrong: ${esc(e.message)}</div>` })
  render()
}
