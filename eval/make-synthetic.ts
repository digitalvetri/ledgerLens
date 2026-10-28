/** Generates eval/synthetic (harness self-test only). */
import { writeFileSync } from 'node:fs';
import { writeMockPng } from '@ledgerlens/core';
import { goodRaw } from '@ledgerlens/core/testutil';

const cases = [
  { name: 'syn_0001', raw: goodRaw({ utr: '330100000001', amount: '₹1,250.00' }), exp: { is_payment_screenshot: true, amount_paise: 125000, utr: '330100000001', txn_status: 'success' }, tags: ['phonepe'] },
  { name: 'syn_0002', raw: { default: goodRaw({ utr: '33010000000', field_confidence: { amount: 0.99, utr: 0.6, txn_datetime: 0.97, payer: 0.9, payee: 0.9, txn_status: 0.99 } }), 'claude-sonnet-5-5': goodRaw({ utr: '330100000002' }) }, exp: { is_payment_screenshot: true, amount_paise: 320000, utr: '330100000002', txn_status: 'success' }, tags: ['cropped_bottom'] },
  { name: 'syn_0003', raw: goodRaw({ txn_status: 'pending', utr: '330100000003' }), exp: { is_payment_screenshot: true, amount_paise: 320000, utr: '330100000003', txn_status: 'pending' }, tags: ['pending'] },
  { name: 'syn_0004', raw: { ...goodRaw(), is_payment_screenshot: false }, exp: { is_payment_screenshot: false }, tags: ['invoice'] },
];
for (const [i, c] of cases.entries()) {
  writeFileSync(`synthetic/${c.name}.png`, writeMockPng(c.raw as Parameters<typeof writeMockPng>[0], { seed: i + 1 }));
  writeFileSync(`synthetic/${c.name}.json`, JSON.stringify({ image: `${c.name}.png`, expected: c.exp, tags: c.tags, message_ts: '2026-10-28T05:20:00Z' }, null, 2));
}
