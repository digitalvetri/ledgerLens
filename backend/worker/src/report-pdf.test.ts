import { describe, expect, it } from 'vitest';
import { buildTallyReport } from '@ledgerlens/core';
import { pdfTextRows } from '@ledgerlens/core/statement-pdf';
import type { ClientReportPayload } from '@ledgerlens/server';
import { buildReportPdf } from '@ledgerlens/server';

const D = (d: number) => new Date(`2026-11-${String(d).padStart(2, '0')}T06:00:00Z`);
function payload(): ClientReportPayload {
  const report = buildTallyReport({
    period: { from: '2026-11-01', to: '2026-11-30' },
    accountIds: [],
    accounts: [{ id: 'a1', kind: 'bank', bankName: 'SBI', accountMasked: 'XX4417' }],
    lines: [
      { id: 'l1', accountId: 'a1', postedAt: D(3), narration: 'UPI/330100000001/Kumar Yarns', refNo: null, debitPaise: 2345000, creditPaise: 0, matchState: 'unmatched', transactionId: null, ignoreReason: null },
      { id: 'l2', accountId: 'a1', postedAt: D(4), narration: 'NEFT Kovai', refNo: 'N1', debitPaise: 0, creditPaise: 1000000, matchState: 'matched', transactionId: 't1', ignoreReason: null },
      { id: 'l3', accountId: 'a1', postedAt: D(5), narration: 'SMS CHGS', refNo: null, debitPaise: 1770, creditPaise: 0, matchState: 'ignored', transactionId: null, ignoreReason: 'sms_charge' },
    ],
    entries: [{ id: 't1', shortId: 'abc12345', txnAt: D(4), amountPaise: 1000000, direction: 'inflow', partyName: 'Kovai', narration: null, utr: null, accountId: 'a1', isCash: false, reviewState: 'approved', reconState: 'matched', bankLineId: 'l2', payMode: 'bank_transfer', proofs: [{ kind: 'screenshot', shortId: 'abc12345', captureId: 'c1' }] }],
    generatedAt: new Date('2026-12-02T06:10:00Z'),
  });
  return JSON.parse(JSON.stringify({ version: 1, firm: { name: 'Sharma & Associates' }, client: { id: 'c', name: 'Ravi Textiles' }, period: { from: '2026-11-01', to: '2026-11-30', label: 'Nov 2026' }, banks: [{ id: 'a1', label: 'SBI XX4417' }], report })) as ClientReportPayload;
}

describe('report PDF (§8.3)', () => {
  it('is an A4 PDF with KPIs, the missing-proof table, ₹ amounts and page numbers', async () => {
    const pdf = await buildReportPdf(payload(), { mode: 'snapshot', version: 3, generatedAt: new Date('2026-12-02T06:10:00Z'), link: 'https://app.example/c/xyz' });
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    const { text, pages } = await pdfTextRows(new Uint8Array(pdf));
    console.log(`report pdf: ${pdf.length} bytes, ${pages} page(s)`);
    expect(text).toContain('Bookkeeping report');
    expect(text).toContain('Ravi Textiles');
    expect(text).toContain('SNAPSHOT v3');
    expect(text).toMatch(/Missing proof \(1\)/);
    expect(text).toContain('₹23,450.00');
    expect(text).toContain('Page 1 of');
    expect(text).toContain('These payments are in your bank statement but no proof was sent');
  });

  it('live mode badge and an empty report still render', async () => {
    const p = payload();
    p.report.buckets.missingProof = [];
    const pdf = await buildReportPdf(p, { mode: 'live', generatedAt: new Date(), link: null });
    const { text } = await pdfTextRows(new Uint8Array(pdf));
    expect(text).toContain('LIVE');
  });
});

describe('report PDF cash section', () => {
  it('shows cash in hand, the cash entries and the below-zero warning', async () => {
    const p = payload();
    p.cash = {
      openingPaise: 300_000, inPaise: 500_000, outPaise: 400_000, closingPaise: 400_000, inCount: 1, outCount: 1, negativeOn: '2026-11-03', lowestPaise: -100_000,
      entries: [
        { id: 'x1', shortId: 'x1', txnAt: '2026-11-03T06:30:00.000Z', partyName: 'Murugan Hardware', narration: null, direction: 'out', amountPaise: 400_000, balancePaise: -100_000, proofs: [{ kind: 'bill', captureId: 'b1' }] },
        { id: 'x2', shortId: 'x2', txnAt: '2026-11-05T06:30:00.000Z', partyName: 'Kumar', narration: null, direction: 'in', amountPaise: 500_000, balancePaise: 400_000, proofs: [] },
      ],
    };
    const pdf = await buildReportPdf(p, { mode: 'live', generatedAt: new Date('2026-12-02T06:10:00Z') });
    const { text } = await pdfTextRows(new Uint8Array(pdf));
    expect(text).toContain('Closing cash in hand');
    expect(text).toMatch(/Cash entries \(2\)/);
    expect(text).toContain('Murugan Hardware');
    expect(text).toContain('Cash went below zero on 03 Nov 2026');
    expect(text).toContain('₹4,000.00');
  });

  it('reports frozen before the cash section existed still render', async () => {
    const pdf = await buildReportPdf(payload(), { mode: 'snapshot', version: 1, generatedAt: new Date('2026-12-02T06:10:00Z') });
    const { text } = await pdfTextRows(new Uint8Array(pdf));
    expect(text).not.toContain('Closing cash in hand');
  });
});
