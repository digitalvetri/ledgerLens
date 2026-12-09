'use client';
/**
 * Document formats — the AuditOS Workstation document screens (1:1 copy), served under /documents.
 * Same route tree as AuditOS (App.tsx), with /workstation/doc → /documents, /workstation/quotations →
 * /documents/quotations and /workstation/engagement → /documents/engagement.
 */
import { useEffect, useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { ToastProvider } from './components/Toast';
import { ConfirmHost } from './components/ConfirmDialog';
import { AuthProvider } from './platform/auth/AuthContext';
import { DocHomePage } from './pages/workstation/doc/DocHome';
import { DocListPage } from './pages/workstation/doc/DocList';
import { DocBuilderPage } from './pages/workstation/doc/DocBuilder';
import { DocPreviewPage } from './pages/workstation/doc/DocPreview';
import { QuotationListPage } from './pages/workstation/quotations/QuotationList';
import { QuotationBuilderPage } from './pages/workstation/quotations/QuotationBuilder';
import { QuotationDetailPage } from './pages/workstation/quotations/QuotationDetail';
import { QuotationPreviewPage } from './pages/workstation/quotations/QuotationPreview';
import { EngagementListPage } from './pages/workstation/engagement/EngagementList';
import { EngagementBuilderPage } from './pages/workstation/engagement/EngagementBuilder';
import { EngagementPreviewPage } from './pages/workstation/engagement/EngagementPreview';
import ServiceMasterPage from './pages/workstation/engagement/ServiceMaster';
import { LetterheadPage } from './pages/workstation/letterhead/LetterheadPage';
import { DocAllPage } from './pages/workstation/doc/DocAll';

export function WorkDocsApp() {
  const [qc] = useState(() => new QueryClient({ defaultOptions: { queries: { staleTime: 15_000, refetchOnWindowFocus: false } } }));
  // The router reads window.location, so render after mount (the page is client-only).
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted) return null;
  return (
    <QueryClientProvider client={qc}>
      <ToastProvider>
        <AuthProvider>
          <div className="de-scope wd-scope">
            <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
              <Routes>
                <Route path="/documents" element={<DocHomePage />} />
                <Route path="/documents/letterhead" element={<LetterheadPage />} />
                <Route path="/documents/all" element={<DocAllPage />} />
                <Route path="/documents/t/:typeId" element={<DocListPage />} />
                <Route path="/documents/t/:typeId/new" element={<DocBuilderPage />} />
                <Route path="/documents/:id/edit" element={<DocBuilderPage />} />
                <Route path="/documents/:id/preview" element={<DocPreviewPage />} />
                <Route path="/documents/quotations" element={<QuotationListPage />} />
                <Route path="/documents/quotations/new" element={<QuotationBuilderPage />} />
                <Route path="/documents/quotations/:id/edit" element={<QuotationBuilderPage />} />
                <Route path="/documents/quotations/:id/preview" element={<QuotationPreviewPage />} />
                <Route path="/documents/quotations/:id" element={<QuotationDetailPage />} />
                <Route path="/documents/engagement" element={<EngagementListPage />} />
                <Route path="/documents/engagement/new" element={<EngagementBuilderPage />} />
                <Route path="/documents/engagement/service-master" element={<ServiceMasterPage />} />
                <Route path="/documents/engagement/:id/edit" element={<EngagementBuilderPage />} />
                <Route path="/documents/engagement/:id/preview" element={<EngagementPreviewPage />} />
                <Route path="*" element={<DocHomePage />} />
              </Routes>
            </BrowserRouter>
          </div>
          <ConfirmHost />
        </AuthProvider>
      </ToastProvider>
    </QueryClientProvider>
  );
}
