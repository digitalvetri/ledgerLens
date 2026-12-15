'use client';
/**
 * Tools & Converters — the source project's Tools screens (1:1 copy), served under /tools.
 * Same route tree as the source (App.tsx): /tools, /tools/documents, /tools/:toolId. The router has no basename so
 * the copied links (`/tools/…`) stay as written.
 */
import { useEffect, useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { ToastProvider } from '../../data-entry/ui-auditos/components/Toast';
import { ToolsPage } from './pages/Tools';
import { ToolDocumentsPage } from './pages/ToolDocuments';
import { ToolWorkspacePage } from './pages/ToolWorkspace';
import { NotFoundPage } from './pages/NotFound';

export function ToolsApp() {
  const [qc] = useState(() => new QueryClient({ defaultOptions: { queries: { staleTime: 15_000, refetchOnWindowFocus: false } } }));
  // The router reads window.location, so render after mount (the page is client-only).
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted) return null;
  return (
    <QueryClientProvider client={qc}>
      <ToastProvider>
        <div className="de-scope tl-scope">
          <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
            <Routes>
              <Route path="/tools" element={<ToolsPage />} />
              <Route path="/tools/documents" element={<ToolDocumentsPage />} />
              <Route path="/book-converter/documents" element={<ToolDocumentsPage section="book_converter" />} />
              <Route path="/tools/:toolId" element={<ToolWorkspacePage />} />
              <Route path="*" element={<NotFoundPage />} />
            </Routes>
          </BrowserRouter>
        </div>
      </ToastProvider>
    </QueryClientProvider>
  );
}
