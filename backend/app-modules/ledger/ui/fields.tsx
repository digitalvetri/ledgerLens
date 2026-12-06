'use client';
import * as React from 'react';
import { parseInrToPaise } from '@ledgerlens/core/money';
import { FieldWithConfidence, Input, Select } from '@ledgerlens/ui';
import type { TxnDTO } from '../server/transactions';
import { PROVIDERS, fromLocalInput, toLocalInput } from '../../shared/ui/format';

export type Draft = {
  amount: string;
  utr: string;
  txnAt: string;
  provider: string;
  txnStatus: string;
  payerName: string;
  payerVpa: string;
  payeeName: string;
  payeeVpa: string;
  remarks: string;
  direction: string;
};

export const draftOf = (t: TxnDTO): Draft => ({
  amount: t.amountPaise == null ? '' : (t.amountPaise / 100).toFixed(2),
  utr: t.utr ?? t.utrRaw ?? '',
  txnAt: toLocalInput(t.txnAt),
  provider: t.provider,
  txnStatus: t.txnStatus,
  payerName: t.payerName ?? '',
  payerVpa: t.payerVpa ?? '',
  payeeName: t.payeeName ?? '',
  payeeVpa: t.payeeVpa ?? '',
  remarks: t.remarks ?? '',
  direction: t.direction,
});

/** Diff a draft against the transaction → PATCH body (only changed fields). Throws on unparseable amount. */
export function patchOf(t: TxnDTO, d: Draft) {
  const base = draftOf(t);
  const p: Record<string, unknown> = {};
  const nn = (s: string) => (s.trim() === '' ? null : s.trim());
  if (d.amount !== base.amount) {
    const v = d.amount.trim() ? parseInrToPaise(d.amount) : null;
    if (d.amount.trim() && v == null) throw new Error('Amount is not a valid rupee value');
    p.amountPaise = v;
  }
  if (d.utr !== base.utr) p.utr = nn(d.utr.replace(/\s/g, ''));
  if (d.txnAt !== base.txnAt) p.txnAt = fromLocalInput(d.txnAt);
  for (const k of ['provider', 'txnStatus', 'direction'] as const) if (d[k] !== base[k]) p[k] = d[k];
  for (const k of ['payerName', 'payerVpa', 'payeeName', 'payeeVpa', 'remarks'] as const) if (d[k] !== base[k]) p[k] = nn(d[k]);
  return p;
}

const FLAG_FIELD: Record<string, keyof Draft> = {
  AMOUNT_MISSING: 'amount',
  AMOUNT_RANGE: 'amount',
  UTR_FORMAT: 'utr',
  UTR_MISSING: 'utr',
  DUP_UTR: 'utr',
  DATE_FUTURE: 'txnAt',
  DATE_STALE: 'txnAt',
  DATE_MISSING: 'txnAt',
  STATUS_NOT_SUCCESS: 'txnStatus',
  VPA_FORMAT: 'payeeVpa',
};
export const firstFlaggedField = (t: TxnDTO): keyof Draft | null => {
  for (const f of t.flags) if (FLAG_FIELD[f.code]) return FLAG_FIELD[f.code]!;
  return null;
};

/** The editable field list used by Review and the transaction page. */
export function TxnFields({ t, draft, setDraft, readOnly, compact }: { t: TxnDTO; draft: Draft; setDraft: (d: Draft) => void; readOnly?: boolean; compact?: boolean }) {
  const flagFor = (field: keyof Draft) => t.flags.find((f) => FLAG_FIELD[f.code] === field && (field !== 'payeeVpa' || f.code === 'VPA_FORMAT'));
  const lowConf = (k: keyof TxnDTO['fieldConfidence']) => {
    const v = t.fieldConfidence[k];
    return t.flags.some((f) => f.code === 'LOW_CONF_FIELD') && v != null && v < 0.85 ? `Low confidence (${v.toFixed(2)})` : null;
  };
  const f = (field: keyof Draft) => {
    const fl = flagFor(field);
    return { flag: fl?.label ?? null, flagTone: (fl?.severity === 'critical' ? 'bad' : 'warn') as 'bad' | 'warn' };
  };
  const set = (k: keyof Draft) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setDraft({ ...draft, [k]: e.target.value });
  const inp = 'h-10 text-[15px]';
  return (
    <div className="flex flex-col gap-0.5">
      <FieldWithConfidence label="Amount" htmlFor="f-amount" confidence={t.fieldConfidence.amount ?? null} {...f('amount')} flag={f('amount').flag ?? lowConf('amount')}>
        <Input id="f-amount" data-field="amount" inputMode="decimal" className={`${inp} num text-right`} value={draft.amount} onChange={set('amount')} readOnly={readOnly} aria-invalid={!!f('amount').flag} />
      </FieldWithConfidence>
      <FieldWithConfidence label="UTR" htmlFor="f-utr" confidence={t.fieldConfidence.utr ?? null} {...f('utr')} flag={f('utr').flag ?? lowConf('utr')}>
        <Input id="f-utr" data-field="utr" inputMode="numeric" className={`${inp} num`} value={draft.utr} onChange={set('utr')} readOnly={readOnly} aria-invalid={!!f('utr').flag} />
      </FieldWithConfidence>
      <FieldWithConfidence label="Date & time" htmlFor="f-date" confidence={t.fieldConfidence.txn_datetime ?? null} {...f('txnAt')}>
        <Input id="f-date" data-field="txnAt" type="datetime-local" className={`${inp} num`} value={draft.txnAt} onChange={set('txnAt')} readOnly={readOnly} />
      </FieldWithConfidence>
      <FieldWithConfidence label="Provider" htmlFor="f-provider">
        <Select id="f-provider" className={inp} value={draft.provider} onChange={set('provider')} disabled={readOnly}>
          {Object.entries(PROVIDERS).map(([v, l]) => (
            <option key={v} value={v}>{l}</option>
          ))}
        </Select>
      </FieldWithConfidence>
      <FieldWithConfidence label="Status" htmlFor="f-status" confidence={t.fieldConfidence.txn_status ?? null} {...f('txnStatus')}>
        <Select id="f-status" data-field="txnStatus" className={inp} value={draft.txnStatus} onChange={set('txnStatus')} disabled={readOnly}>
          <option value="success">Success</option>
          <option value="pending">Pending</option>
          <option value="failed">Failed</option>
          <option value="unknown">Unknown</option>
        </Select>
      </FieldWithConfidence>
      {!compact ? (
        <>
          <FieldWithConfidence label="Payer" htmlFor="f-payer" confidence={t.fieldConfidence.payer ?? null}>
            <Input id="f-payer" className={inp} value={draft.payerName} onChange={set('payerName')} readOnly={readOnly} />
          </FieldWithConfidence>
          <FieldWithConfidence label="Payer VPA" htmlFor="f-payer-vpa">
            <Input id="f-payer-vpa" className={`${inp} num text-[14px]`} value={draft.payerVpa} onChange={set('payerVpa')} readOnly={readOnly} />
          </FieldWithConfidence>
        </>
      ) : null}
      <FieldWithConfidence label="Payee" htmlFor="f-payee" confidence={t.fieldConfidence.payee ?? null}>
        <Input id="f-payee" className={inp} value={draft.payeeName} onChange={set('payeeName')} readOnly={readOnly} />
      </FieldWithConfidence>
      {!compact ? (
        <>
          <FieldWithConfidence label="Payee VPA" htmlFor="f-payee-vpa" {...f('payeeVpa')}>
            <Input id="f-payee-vpa" data-field="payeeVpa" className={`${inp} num text-[14px]`} value={draft.payeeVpa} onChange={set('payeeVpa')} readOnly={readOnly} />
          </FieldWithConfidence>
          <FieldWithConfidence label="Direction" htmlFor="f-dir">
            <Select id="f-dir" className={inp} value={draft.direction} onChange={set('direction')} disabled={readOnly}>
              <option value="outflow">Out (paid)</option>
              <option value="inflow">In (received)</option>
              <option value="unknown">Unknown</option>
            </Select>
          </FieldWithConfidence>
          <FieldWithConfidence label="Remarks" htmlFor="f-remarks">
            <Input id="f-remarks" className={inp} value={draft.remarks} onChange={set('remarks')} readOnly={readOnly} />
          </FieldWithConfidence>
        </>
      ) : null}
    </div>
  );
}
