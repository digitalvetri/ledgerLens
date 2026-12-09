/**
 * §8.3 client report PDF — A4, built from the SAME payload as the share page (no headless browser).
 * Vector donut and bars are drawn with pdfkit paths. Noto Sans (bundled, has ₹) is used for all text.
 */
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import { formatInr } from '@ledgerlens/core/money';
import type { ClientReportPayload } from './tally-data';

const here = dirname(fileURLToPath(import.meta.url));
/** Noto Sans (has ₹) is bundled in backend/worker/assets/fonts; REPORT_FONT_DIR overrides (e.g. in a container). */
function fontPath(name: string) {
  const dirs = [
    process.env.REPORT_FONT_DIR,
    join(here, '../../worker/assets/fonts'),
    join(process.cwd(), 'assets/fonts'),
    join(process.cwd(), 'backend/worker/assets/fonts'),
    join(process.cwd(), '../../backend/worker/assets/fonts'),
  ].filter(Boolean) as string[];
  for (const d of dirs) if (existsSync(join(d, name))) return join(d, name);
  throw new Error(`font ${name} not found (looked in ${dirs.join(', ')})`);
}

const C = { text: '#16181d', text2: '#4a505c', text3: '#7a808c', line: '#e3e5ea', ok: '#1f8a5b', bad: '#c2410c', warn: '#b7791f', gold: '#b8892f', surface2: '#f5f6f8' };
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const ist = (iso: string | Date | null) => {
  if (!iso) return '—';
  const d = new Date(new Date(iso).getTime() + 330 * 60_000);
  return `${String(d.getUTCDate()).padStart(2, '0')} ${MON[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
};
const istTime = (d: Date) => {
  const x = new Date(d.getTime() + 330 * 60_000);
  return `${ist(d)}, ${String(x.getUTCHours()).padStart(2, '0')}:${String(x.getUTCMinutes()).padStart(2, '0')}`;
};
const pct = (v: number) => `${Math.floor(v * 100)}%`;
const amt = (l: { debitPaise: number; creditPaise: number }) => l.debitPaise || l.creditPaise;

export interface PdfOptions {
  mode: 'live' | 'snapshot';
  version?: number | null;
  generatedAt: Date;
  link?: string | null;
}

export async function buildReportPdf(p: ClientReportPayload, o: PdfOptions): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'A4', margins: { top: 48, bottom: 56, left: 44, right: 44 }, bufferPages: true, info: { Title: `${p.client.name} — ${p.period.label}`, Author: p.firm.name, Producer: 'LedgerLens', CreationDate: o.generatedAt } });
  doc.registerFont('r', fontPath('NotoSans-Regular.ttf'));
  doc.registerFont('b', fontPath('NotoSans-Bold.ttf'));
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((res) => doc.on('end', () => res(Buffer.concat(chunks))));
  const W = doc.page.width - 88;
  const L = 44;
  const r = p.report;
  const missing = r.buckets.missingProof;
  const bankLabel = (id: string | null) => p.banks.find((b) => b.id === id)?.label ?? '—';

  // ---------------------------------------------------------------- cover summary
  doc.font('b').fontSize(10).fillColor(C.gold).text(p.firm.name.toUpperCase(), L, 48, { characterSpacing: 1 });
  doc.font('b').fontSize(22).fillColor(C.text).text('Bookkeeping report', L, 66);
  doc.font('r').fontSize(12).fillColor(C.text2).text(`${p.client.name} · ${p.period.label} · ${p.banks.map((b) => b.label).join(', ') || 'All banks'}`, L, 96, { width: W });
  const badge = o.mode === 'live' ? `LIVE • updated ${istTime(o.generatedAt)}` : `SNAPSHOT v${o.version ?? 1} • generated ${istTime(o.generatedAt)}`;
  doc.font('b').fontSize(9).fillColor(o.mode === 'live' ? C.ok : C.text2).text(badge, L, 118);

  // ---------------------------------------------------------------- KPI cards
  // No bank lines → nothing was compared; "100%" would be misleading. Old snapshots have no `lines` (undefined ≠ 0).
  const noLines = r.coverage.lines === 0;
  const kpis: [string, string, string?][] = [
    ['Bank money out', formatInr(r.totals.bankDebits)],
    ['Bank money in', formatInr(r.totals.bankCredits)],
    ['Proofs received', String(r.buckets.matched.length + r.buckets.proofNotInBank.length + r.buckets.cashEntries.length)],
    noLines ? ['Coverage', '—', 'No bank lines in this period'] : ['Coverage', pct(r.coverage.byCount), `${pct(r.coverage.byValue)} of the money`],
    ['Missing proof', String(missing.length), formatInr(missing.reduce((s, l) => s + amt(l), 0))],
  ];
  const kw = (W - 4 * 8) / 5;
  kpis.forEach(([k, v, sub], i) => {
    const x = L + i * (kw + 8);
    doc.roundedRect(x, 142, kw, 62, 6).lineWidth(0.8).strokeColor(k === 'Missing proof' && missing.length ? C.bad : C.line).stroke();
    doc.font('r').fontSize(8).fillColor(C.text3).text(k, x + 8, 150, { width: kw - 16 });
    doc.font('b').fontSize(13).fillColor(k === 'Missing proof' && missing.length ? C.bad : C.text).text(v, x + 8, 163, { width: kw - 16 });
    if (sub) doc.font('r').fontSize(7.5).fillColor(C.text3).text(sub, x + 8, 184, { width: kw - 16 });
  });

  // ---------------------------------------------------------------- charts
  const cy = 222;
  // donut
  const cx0 = L + 60;
  const cy0 = cy + 62;
  const total = r.buckets.matched.length + missing.length;
  const share = total ? r.buckets.matched.length / total : 0;
  donut(doc, cx0, cy0, 52, 34, share);
  doc.font('b').fontSize(14).fillColor(C.text).text(noLines ? '—' : pct(r.coverage.byCount), cx0 - 40, cy0 - 10, { width: 80, align: 'center' });
  doc.font('r').fontSize(7).fillColor(C.text3).text('covered', cx0 - 40, cy0 + 7, { width: 80, align: 'center' });
  // per-bank bars
  const bx = L + 140;
  const bw = 170;
  doc.font('b').fontSize(9).fillColor(C.text2).text('By bank', bx, cy);
  const maxN = Math.max(1, ...r.coverage.perAccount.map((a) => a.lineCount));
  r.coverage.perAccount.slice(0, 6).forEach((a, i) => {
    const y = cy + 16 + i * 18;
    doc.font('r').fontSize(7.5).fillColor(C.text2).text(bankLabel(a.accountId), bx, y + 2, { width: 60, ellipsis: true, lineBreak: false });
    const w1 = ((bw - 66) * a.matchedCount) / maxN;
    const w2 = ((bw - 66) * a.missingCount) / maxN;
    doc.rect(bx + 64, y, w1, 10).fill(C.ok);
    doc.rect(bx + 64 + w1, y, w2, 10).fill(C.bad);
  });
  // weekly coverage bars
  const wx = L + 330;
  const ww = W - 330;
  doc.font('b').fontSize(9).fillColor(C.text2).text('Coverage by week', wx, cy);
  const weeks = r.coverage.perWeek.slice(-10);
  const colW = weeks.length ? Math.min(22, (ww - 4) / weeks.length - 4) : 0;
  weeks.forEach((w, i) => {
    const h = 90 * w.byCount;
    const x = wx + i * (colW + 4);
    doc.rect(x, cy + 16, colW, 90).fill(C.surface2);
    doc.rect(x, cy + 16 + 90 - h, colW, h).fill(C.gold);
    doc.font('r').fontSize(6).fillColor(C.text3).text(ist(`${w.weekStart}T00:00:00+05:30`).slice(0, 6), x - 3, cy + 110, { width: colW + 6, align: 'center' });
  });
  // Legend swatches are drawn (the font has no ■ glyph).
  doc.rect(bx, cy + 128, 7, 7).fill(C.ok);
  doc.font('r').fontSize(7.5).fillColor(C.text2).text('Has proof', bx + 10, cy + 126);
  doc.rect(bx + 62, cy + 128, 7, 7).fill(C.bad);
  doc.font('r').fontSize(7.5).fillColor(C.text2).text('Missing proof', bx + 72, cy + 126);

  // ---------------------------------------------------------------- tables
  let y = cy + 150;
  const table = (title: string, hint: string, cols: { h: string; w: number; align?: 'left' | 'right' }[], rows: string[][], tone: string) => {
    if (y > doc.page.height - 140) {
      doc.addPage();
      y = 48;
    }
    doc.font('b').fontSize(12).fillColor(tone).text(`${title} (${rows.length})`, L, y);
    y += 17;
    doc.font('r').fontSize(8).fillColor(C.text3).text(hint, L, y, { width: W });
    y += 14;
    const header = () => {
      let x = L;
      doc.rect(L, y, W, 16).fill(C.surface2);
      for (const c of cols) {
        doc.font('b').fontSize(7.5).fillColor(C.text2).text(c.h, x + 4, y + 4, { width: c.w - 8, align: c.align ?? 'left' });
        x += c.w;
      }
      y += 18;
    };
    if (!rows.length) {
      doc.font('r').fontSize(8.5).fillColor(C.text3).text('Nothing here.', L, y);
      y += 22;
      return;
    }
    header();
    for (const row of rows) {
      if (y > doc.page.height - 80) {
        doc.addPage();
        y = 48;
        header();
      }
      let x = L;
      const h = Math.max(...row.map((cell, i) => doc.font('r').fontSize(8).heightOfString(cell, { width: cols[i]!.w - 8 }))) + 6;
      row.forEach((cell, i) => {
        doc.font('r').fontSize(8).fillColor(C.text).text(cell, x + 4, y + 3, { width: cols[i]!.w - 8, align: cols[i]!.align ?? 'left' });
        x += cols[i]!.w;
      });
      y += h;
      doc.moveTo(L, y).lineTo(L + W, y).lineWidth(0.4).strokeColor(C.line).stroke();
    }
    y += 16;
  };
  const lineCols = [{ h: 'Date', w: 70 }, { h: 'Bank', w: 80 }, { h: 'Narration', w: W - 70 - 80 - 90 - 70 }, { h: 'Amount', w: 90, align: 'right' as const }, { h: 'Ref', w: 70 }];
  const lineRow = (l: (typeof missing)[number]) => [ist(l.postedAt as unknown as string), bankLabel(l.accountId), l.narration, `${formatInr(amt(l))} ${l.debitPaise ? 'out' : 'in'}`, l.refNo ?? '—'];
  table('Missing proof', 'These payments are in your bank statement but no proof was sent. Ask your auditor to send them.', lineCols, missing.map(lineRow), C.bad);
  table(
    'Proof not found in bank',
    'Proof was sent for these, but they are not in the chosen bank statements.',
    [{ h: 'Date', w: 70 }, { h: 'Party', w: W - 70 - 100 - 110 }, { h: 'Amount', w: 100, align: 'right' }, { h: 'UTR', w: 110 }],
    r.buckets.proofNotInBank.map((e) => [ist(e.txnAt as unknown as string), e.partyName ?? '—', `${formatInr(e.amountPaise)} ${e.direction === 'inflow' ? 'in' : 'out'}`, e.utr ?? '—']),
    C.warn,
  );
  table('No proof needed', 'Bank charges, interest and similar lines.', lineCols, r.buckets.ignored.map(lineRow), C.text2);
  table(
    'Matched',
    'Bank line and proof agree.',
    [{ h: 'Date', w: 70 }, { h: 'Bank', w: 80 }, { h: 'Narration', w: W - 70 - 80 - 100 - 60 }, { h: 'Amount', w: 100, align: 'right' }, { h: 'Proofs', w: 60 }],
    r.buckets.matched.map(({ line, entry }) => [ist(line.postedAt as unknown as string), bankLabel(line.accountId), line.narration, formatInr(amt(line)), String(entry.proofs.length)]),
    C.ok,
  );

  // ---------------------------------------------------------------- cash (same rules as Bookkeeping → Cash Book)
  const cash = p.cash;
  if (cash) {
    if (y > doc.page.height - 220) {
      doc.addPage();
      y = 48;
    }
    doc.font('b').fontSize(14).fillColor(C.text).text('Cash', L, y);
    y += 20;
    doc.font('r').fontSize(8).fillColor(C.text3).text('Money paid or received in cash. Cash is not in any bank statement — the bill or message is its only proof.', L, y, { width: W });
    y += 16;
    const ck: [string, string, string?, boolean?][] = [
      ['Opening cash in hand', formatInr(cash.openingPaise), cash.openingOn ? `on ${ist(`${cash.openingOn}T12:00:00+05:30`)}` : undefined],
      ['Cash received', formatInr(cash.inPaise), `${cash.inCount} entr${cash.inCount === 1 ? 'y' : 'ies'}`],
      ['Cash spent', formatInr(cash.outPaise), `${cash.outCount} entr${cash.outCount === 1 ? 'y' : 'ies'}`],
      ['Closing cash in hand', formatInr(cash.closingPaise), undefined, cash.closingPaise < 0],
    ];
    const cw = (W - 3 * 8) / 4;
    ck.forEach(([k, v, sub, bad], i) => {
      const x = L + i * (cw + 8);
      doc.roundedRect(x, y, cw, 54, 6).lineWidth(0.8).strokeColor(bad ? C.bad : C.line).stroke();
      doc.font('r').fontSize(8).fillColor(C.text3).text(k, x + 8, y + 7, { width: cw - 16 });
      doc.font('b').fontSize(12).fillColor(bad ? C.bad : C.text).text(v, x + 8, y + 20, { width: cw - 16 });
      if (sub) doc.font('r').fontSize(7.5).fillColor(C.text3).text(sub, x + 8, y + 38, { width: cw - 16 });
    });
    y += 66;
    if (cash.negativeOn) {
      const msg = `${cash.openingPaise < 0 ? 'Cash in hand was already below zero at the start of this period' : `Cash went below zero on ${ist(`${cash.negativeOn}T12:00:00+05:30`)}`} (lowest ${formatInr(cash.lowestPaise)}). More cash was spent than received — some cash received may not be recorded yet.`;
      const h = doc.font('r').fontSize(8.5).heightOfString(msg, { width: W - 20 }) + 12;
      doc.roundedRect(L, y, W, h, 5).lineWidth(0.8).strokeColor(C.warn).stroke();
      doc.font('r').fontSize(8.5).fillColor(C.warn).text(msg, L + 10, y + 6, { width: W - 20 });
      y += h + 10;
    }
    table(
      'Cash entries',
      'Every cash entry in the period, with the cash in hand after it.',
      [{ h: 'Date', w: 70 }, { h: 'Party / note', w: W - 70 - 85 - 85 - 90 - 60 }, { h: 'Received', w: 85, align: 'right' }, { h: 'Spent', w: 85, align: 'right' }, { h: 'Cash in hand', w: 90, align: 'right' }, { h: 'Proof', w: 60 }],
      cash.entries.map((e) => [
        ist(e.txnAt),
        e.transfer ? `${e.direction === 'in' ? 'Withdrawn from' : 'Deposited in'} ${e.partyName ?? 'bank'}` : (e.partyName ?? e.narration ?? '—'),
        e.direction === 'in' ? formatInr(e.amountPaise) : '',
        e.direction === 'out' ? formatInr(e.amountPaise) : '',
        formatInr(e.balancePaise),
        e.proofs.length ? (e.proofs[0]!.kind === 'bill' ? 'Bill' : e.proofs[0]!.kind === 'text' ? 'Message' : 'Screenshot') : e.transfer ? 'Bank' : 'None',
      ]),
      C.text,
    );
  }

  // ---------------------------------------------------------------- footer on every page
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const fy = doc.page.height - 36;
    doc.font('r').fontSize(7).fillColor(C.text3);
    doc.text(`${o.link ? `View online: ${o.link} · ` : ''}Generated ${istTime(o.generatedAt)} IST`, L, fy, { width: W - 60, lineBreak: false, ellipsis: true });
    doc.text(`Page ${i + 1} of ${range.count}`, L + W - 60, fy, { width: 60, align: 'right', lineBreak: false });
  }
  doc.end();
  return done;
}

/** Vector donut: green arc for `share`, red for the rest. */
function donut(doc: PDFKit.PDFDocument, cx: number, cy: number, R: number, r: number, share: number) {
  const seg = (a0: number, a1: number, color: string) => {
    if (a1 - a0 <= 0.0001) return;
    const large = a1 - a0 > Math.PI ? 1 : 0;
    const p = (rad: number, a: number) => [cx + rad * Math.sin(a), cy - rad * Math.cos(a)] as const;
    const [x0, y0] = p(R, a0);
    const [x1, y1] = p(R, a1);
    const [x2, y2] = p(r, a1);
    const [x3, y3] = p(r, a0);
    doc.path(`M ${x0} ${y0} A ${R} ${R} 0 ${large} 1 ${x1} ${y1} L ${x2} ${y2} A ${r} ${r} 0 ${large} 0 ${x3} ${y3} Z`).fill(color);
  };
  const full = Math.PI * 2 - 0.0002;
  if (share >= 1) seg(0, full, C.ok);
  else if (share <= 0) seg(0, full, C.bad);
  else {
    seg(0, full * share, C.ok);
    seg(full * share, full, C.bad);
  }
}
