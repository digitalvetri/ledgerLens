import { INVENTORY_ENABLED } from '../lib/bookkeeping';
import { useParams, Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { Button } from '../components/Button';
import { bookkeepingAccountingApi } from '../lib/bookkeeping';
import { DataTable, Money, Panel, Loading, ErrorNote, usePeriod, ReportHeader, ExportButtons } from '../ui';

/**
 * /sales and /purchase — the trade workspaces.
 *
 * One component, two modes: the register for the period, the outstanding
 * position for the counterparties, and the shortcuts that create the
 * documents in that cycle. Every figure comes from the same vouchers the
 * reports read.
 */
export function BookkeepingTrade({ mode }: { mode: 'sales' | 'purchase' }) {
  const { companyId = '' } = useParams();
  const { from, to } = usePeriod();
  const navigate = useNavigate();
  const base = `/companies/${companyId}`;
  const isSales = mode === 'sales';

  const registerQ = useQuery({
    queryKey: ['tally.register', companyId, mode, from, to],
    queryFn: () => bookkeepingAccountingApi.register(companyId, mode, { from, to }),
  });
  const notesQ = useQuery({
    queryKey: ['tally.register', companyId, isSales ? 'credit_note' : 'debit_note', from, to],
    queryFn: () => bookkeepingAccountingApi.register(companyId, isSales ? 'credit_note' : 'debit_note', { from, to }),
  });
  const outstandingQ = useQuery({
    queryKey: ['tally.outstandings', companyId, isSales ? 'receivable' : 'payable', to],
    queryFn: () => bookkeepingAccountingApi.outstandings(companyId, isSales ? 'receivable' : 'payable', { as_of: to }),
  });

  const shortcuts: { code: string; label: string }[] = isSales
    ? [
        { code: 'quotation', label: 'Quotation' },
        { code: 'sales_order', label: 'Sales order' },
        ...(INVENTORY_ENABLED ? [{ code: 'delivery_note', label: 'Delivery note' }] : []),
        { code: 'sales', label: 'Sales invoice' },
        { code: 'credit_note', label: 'Credit note' },
        { code: 'receipt', label: 'Receipt' },
      ]
    : [
        { code: 'purchase_order', label: 'Purchase order' },
        ...(INVENTORY_ENABLED ? [{ code: 'receipt_note', label: 'Receipt note' }] : []),
        { code: 'purchase', label: 'Purchase invoice' },
        { code: 'debit_note', label: 'Debit note' },
        { code: 'payment', label: 'Payment' },
      ];

  if (registerQ.isLoading) return <Loading />;
  if (registerQ.isError) return <ErrorNote message={(registerQ.error as Error).message} />;
  const reg = registerQ.data!;

  const columns = [
    { key: 'date', label: 'Date', value: (r: typeof reg.items[number]) => r.date },
    { key: 'no', label: 'No.', value: (r: typeof reg.items[number]) => r.voucher_number, render: (r: typeof reg.items[number]) => <Link to={`${base}/vouchers/${r.voucher_id}`} className="text-neutral-900 font-medium hover:text-gold">{r.voucher_number}</Link> },
    { key: 'party', label: isSales ? 'Customer' : 'Supplier', value: (r: typeof reg.items[number]) => r.party_name ?? '' },
    { key: 'taxable', label: 'Taxable', align: 'right' as const, value: (r: typeof reg.items[number]) => r.taxable_value_paise / 100, render: (r: typeof reg.items[number]) => <Money paise={r.taxable_value_paise} /> },
    { key: 'tax', label: 'Tax', align: 'right' as const, value: (r: typeof reg.items[number]) => (r.cgst_paise + r.sgst_paise + r.igst_paise) / 100, render: (r: typeof reg.items[number]) => <Money paise={r.cgst_paise + r.sgst_paise + r.igst_paise} /> },
    { key: 'total', label: 'Total', align: 'right' as const, value: (r: typeof reg.items[number]) => r.grand_total_paise / 100, render: (r: typeof reg.items[number]) => <Money paise={r.grand_total_paise} /> },
  ];

  return (
    <div data-testid={`tally-${mode}`}>
      <ReportHeader
        title={isSales ? 'Sales' : 'Purchase'}
        subtitle={`${from} to ${to}`}
        actions={
          <>
            <ExportButtons filename={`${mode}-register.csv`} rows={reg.items} columns={columns} />
            <Button variant="primary" size="sm" onClick={() => navigate(`${base}/vouchers/new?type=${mode}`)}>
              <Plus size={14} className="mr-1" /> New {isSales ? 'invoice' : 'bill'}
            </Button>
          </>
        }
      />

      <div className="flex flex-wrap gap-2 mb-4 print:hidden">
        {shortcuts.map((s) => (
          <Link
            key={s.code}
            to={`${base}/vouchers/new?type=${s.code}`}
            className="h-8 px-3 inline-flex items-center text-12 border border-neutral-300 rounded bg-white hover:border-gold"
          >
            + {s.label}
          </Link>
        ))}
      </div>

      <OrdersPanel companyId={companyId} kind={mode} base={base} />

      <div className="grid grid-cols-2 md:grid-cols-4 gap-2 mb-4">
        <Box label={isSales ? 'Sales value' : 'Purchase value'} paise={reg.totals.taxableValuePaise} />
        <Box label="Tax" paise={reg.totals.cgstPaise + reg.totals.sgstPaise + reg.totals.igstPaise} />
        <Box label="Invoice total" paise={reg.totals.grandTotalPaise} />
        <Box label={isSales ? 'Receivable' : 'Payable'} paise={outstandingQ.data?.totalPaise ?? 0} />
      </div>

      <Panel title={`${isSales ? 'Sales' : 'Purchase'} register`} className="mb-4">
        <DataTable
          minWidth="760px" rows={reg.items} rowKey={(r) => r.voucher_id} columns={columns}
          onRowClick={(r) => navigate(`${base}/vouchers/${r.voucher_id}`)}
          empty={`No ${isSales ? 'invoices' : 'bills'} in this period.`}
          footer={
            <tr>
              <td className="px-3 py-2" colSpan={3}>Total</td>
              <td className="px-3 py-2 text-right"><Money paise={reg.totals.taxableValuePaise} bold /></td>
              <td className="px-3 py-2 text-right"><Money paise={reg.totals.cgstPaise + reg.totals.sgstPaise + reg.totals.igstPaise} bold /></td>
              <td className="px-3 py-2 text-right"><Money paise={reg.totals.grandTotalPaise} bold /></td>
            </tr>
          }
        />
      </Panel>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        <Panel
          title={isSales ? 'Customer outstanding' : 'Supplier outstanding'}
          actions={<Link to={`${base}/reports/outstandings?side=${isSales ? 'receivable' : 'payable'}`} className="text-12 text-gold hover:underline">Bill-wise →</Link>}
        >
          <DataTable
            minWidth="420px"
            rows={outstandingQ.data?.parties ?? []}
            rowKey={(p) => p.ledger_id}
            columns={[
              { key: 'party', label: 'Party', value: (p) => p.ledger_name, render: (p) => <Link to={`${base}/reports/ledger/${p.ledger_id}`} className="text-neutral-900 hover:text-gold">{p.ledger_name}</Link> },
              { key: 'bills', label: 'Open bills', align: 'right', value: (p) => p.bills.length },
              { key: 'total', label: 'Outstanding', align: 'right', value: (p) => p.total_paise / 100, render: (p) => <Money paise={p.total_paise} /> },
            ]}
            empty="Nothing outstanding."
          />
        </Panel>

        <Panel title={isSales ? 'Credit notes' : 'Debit notes'}>
          <DataTable
            minWidth="420px"
            rows={notesQ.data?.items ?? []}
            rowKey={(r) => r.voucher_id}
            columns={[
              { key: 'date', label: 'Date', value: (r) => r.date },
              { key: 'no', label: 'No.', value: (r) => r.voucher_number, render: (r) => <Link to={`${base}/vouchers/${r.voucher_id}`} className="text-neutral-900 hover:text-gold">{r.voucher_number}</Link> },
              { key: 'party', label: 'Party', value: (r) => r.party_name ?? '' },
              { key: 'total', label: 'Total', align: 'right', value: (r) => r.grand_total_paise / 100, render: (r) => <Money paise={r.grand_total_paise} /> },
            ]}
            empty="None in this period."
          />
        </Panel>
      </div>
    </div>
  );
}

function Box({ label, paise }: { label: string; paise: number }) {
  return (
    <div className="bg-white border border-neutral-200 rounded p-3">
      <div className="text-11 text-neutral-500">{label}</div>
      <div className="text-16 font-semibold text-neutral-900 mt-0.5"><Money paise={paise} /></div>
    </div>
  );
}

/**
 * Orders awaiting conversion: the client's purchase / sales order documents and the order vouchers typed in Books.
 * An order never posts; "Convert" opens an editable invoice made from it (pages/BookkeepingOrderConvert.tsx).
 */
function OrdersPanel({ companyId, kind, base }: { companyId: string; kind: 'sales' | 'purchase'; base: string }) {
  const q = useQuery({ queryKey: ['tally.orders', companyId, kind], queryFn: () => bookkeepingAccountingApi.orders(companyId, kind) });
  const rows = q.data?.items ?? [];
  if (!rows.length) return null;
  const label = { pending: 'Pending', partial: 'Partially converted', converted: 'Fully converted', not_read: 'Not read yet' } as const;
  const tone = { pending: 'text-neutral-700', partial: 'text-gold', converted: 'text-success', not_read: 'text-neutral-500' } as const;
  return (
    <Panel title={kind === 'sales' ? 'Sales orders' : 'Purchase orders'} className="mb-4"
      actions={<span className="text-12 text-neutral-500">Orders never post — convert one into an invoice</span>}>
      <DataTable
        minWidth="820px" rows={rows} rowKey={(r) => `${r.source}-${r.refId}`}
        columns={[
          { key: 'no', label: 'Order', value: (r) => r.number, render: (r) => <span className="font-medium text-neutral-900">{r.number}<span className="block text-11 text-neutral-500 font-normal">{r.source === 'document' ? `Client document${r.fileName ? ` · ${r.fileName}` : ''}` : 'Order voucher'}</span></span> },
          { key: 'date', label: 'Date', value: (r) => r.date ?? '' },
          { key: 'party', label: kind === 'sales' ? 'Customer' : 'Supplier', value: (r) => r.party },
          { key: 'value', label: 'Order value', align: 'right', value: (r) => r.orderValuePaise / 100, render: (r) => (r.read ? <Money paise={r.orderValuePaise} /> : <span className="text-neutral-400">—</span>) },
          { key: 'billed', label: 'Invoiced', align: 'right', value: (r) => r.billedPaise / 100, render: (r) => <Money paise={r.billedPaise} /> },
          { key: 'left', label: 'Left', align: 'right', value: (r) => r.remainingPaise / 100, render: (r) => (r.read ? <Money paise={r.remainingPaise} /> : <span className="text-neutral-400">—</span>) },
          { key: 'status', label: 'Status', value: (r) => label[r.status], render: (r) => <span className={`text-12 font-medium ${tone[r.status]}`}>{label[r.status]}{r.invoices ? ` · ${r.invoices} invoice${r.invoices > 1 ? 's' : ''}` : ''}</span> },
          { key: 'go', label: '', value: () => '', render: (r) => <Link to={`${base}/orders/${r.source}/${r.refId}`}><Button size="sm" variant={r.status === 'converted' ? 'secondary' : 'primary'}>{r.status === 'converted' ? 'View' : `Convert to ${kind === 'sales' ? 'sales' : 'purchase'} invoice`}</Button></Link> },
        ]}
      />
    </Panel>
  );
}
