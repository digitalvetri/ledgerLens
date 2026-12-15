'use client';
/**
 * Books — the AuditOS Bookkeeping screens (1:1 copy), served under /auditos-books.
 * Same route tree as AuditOS (App.tsx).
 */
import { useEffect, useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { ToastProvider } from './components/Toast';
import { ConfirmHost } from './components/ConfirmDialog';
import { BookkeepingHome } from './pages/BookkeepingHome';
import { BookkeepingCompanies } from './pages/BookkeepingCompanies';
import { BookkeepingWorkspace } from './pages/BookkeepingWorkspace';
import { BookkeepingDashboard } from './pages/BookkeepingDashboard';
import { BookkeepingGroups } from './pages/BookkeepingGroups';
import { BookkeepingLedgers } from './pages/BookkeepingLedgers';
import { BookkeepingVouchers } from './pages/BookkeepingVouchers';
import { BookkeepingVoucherEditor } from './pages/BookkeepingVoucherEditor';
import { BookkeepingVoucherDetail } from './pages/BookkeepingVoucherDetail';
import { BookkeepingOrderConvert } from './pages/BookkeepingOrderConvert';
import { BookkeepingTrade } from './pages/BookkeepingTrade';
import { INVENTORY_ENABLED } from './lib/bookkeeping';
import { BookkeepingInventory, BookkeepingStockItemPage } from './pages/BookkeepingInventory';
import { BookkeepingBanking } from './pages/BookkeepingBanking';
import { BookkeepingGst } from './pages/BookkeepingGst';
import { BookkeepingPayroll } from './pages/BookkeepingPayroll';
import { BookkeepingAudit } from './pages/BookkeepingAudit';
import { BookkeepingImportPage } from './pages/BookkeepingImport';
import { BookkeepingClientDashboardPage } from './pages/BookkeepingClientDashboard';
import { BookkeepingUtilities } from './pages/BookkeepingUtilities';
import { BookkeepingSettings } from './pages/BookkeepingSettings';
import { BookkeepingReports } from './pages/BookkeepingReports';
import { BookkeepingBookPage, BookkeepingLedgerStatement, BookkeepingRegisterPage, BookkeepingReportPage } from './pages/BookkeepingReportPage';

export function AuditosBooksApp() {
  const [qc] = useState(() => new QueryClient({ defaultOptions: { queries: { staleTime: 15_000, refetchOnWindowFocus: false } } }));
  // The router reads window.location, so render after mount (the page is client-only).
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  // Ledger → Books posted something (the app shell's live connection re-sends it as `ll:live`): refetch what is on screen.
  useEffect(() => {
    const onLive = (e: Event) => {
      if ((e as CustomEvent<{ type?: string }>).detail?.type === 'books') void qc.invalidateQueries();
    };
    window.addEventListener('ll:live', onLive);
    return () => window.removeEventListener('ll:live', onLive);
  }, [qc]);
  if (!mounted) return null;
  return (
    <QueryClientProvider client={qc}>
      <ToastProvider>
        <div className="de-scope">
          <BrowserRouter basename="/auditos-books" future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
            <Routes>
              <Route index element={<BookkeepingHome />} />
              <Route path="companies" element={<BookkeepingCompanies />} />
              <Route path="companies/:companyId" element={<BookkeepingWorkspace />}>
                <Route index element={<BookkeepingDashboard />} />
                <Route path="masters/groups" element={<BookkeepingGroups />} />
                <Route path="masters/ledgers" element={<BookkeepingLedgers />} />
                <Route path="vouchers" element={<BookkeepingVouchers />} />
                <Route path="vouchers/new" element={<BookkeepingVoucherEditor />} />
                <Route path="vouchers/:voucherId" element={<BookkeepingVoucherDetail />} />
                <Route path="vouchers/:voucherId/edit" element={<BookkeepingVoucherEditor />} />
                <Route path="orders/:source/:refId" element={<BookkeepingOrderConvert />} />
                <Route path="sales" element={<BookkeepingTrade mode="sales" />} />
                <Route path="purchase" element={<BookkeepingTrade mode="purchase" />} />
                {INVENTORY_ENABLED ? <Route path="inventory" element={<BookkeepingInventory />} /> : null}
                {INVENTORY_ENABLED ? <Route path="inventory/items/:itemId" element={<BookkeepingStockItemPage />} /> : null}
                <Route path="banking" element={<BookkeepingBanking />} />
                <Route path="gst" element={<BookkeepingGst />} />
                <Route path="payroll" element={<BookkeepingPayroll />} />
                <Route path="audit" element={<BookkeepingAudit />} />
                <Route path="import" element={<BookkeepingImportPage />} />
                <Route path="client-dashboard" element={<BookkeepingClientDashboardPage />} />
                <Route path="utilities" element={<BookkeepingUtilities />} />
                <Route path="settings" element={<BookkeepingSettings />} />
                <Route path="reports" element={<BookkeepingReports />} />
                <Route path="reports/ledger/:ledgerId" element={<BookkeepingLedgerStatement />} />
                <Route path="reports/register/:typeCode" element={<BookkeepingRegisterPage />} />
                <Route path="reports/book/:kind" element={<BookkeepingBookPage />} />
                <Route path="reports/:reportId" element={<BookkeepingReportPage />} />
              </Route>
            </Routes>
          </BrowserRouter>
          <ConfirmHost />
        </div>
      </ToastProvider>
    </QueryClientProvider>
  );
}
