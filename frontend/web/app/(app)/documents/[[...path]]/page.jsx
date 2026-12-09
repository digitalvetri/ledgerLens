// Document formats: statutory documents, quotations and engagement letters (a 1:1 copy of the AuditOS Workstation
// document screens); every /documents/* address is handled by the screens' own router.
// Plain .jsx for the same reason as data-entry/[[...path]]/page.jsx: the screens are type-checked by their own
// tsconfig (backend/app-modules/work-docs/tsconfig.json) in `pnpm typecheck`.
import { WorkDocsApp } from '@ledgerlens/modules/work-docs/ui/app';

export const metadata = { title: 'Document formats' };

export default function DocumentsPage() {
  return <WorkDocsApp />;
}
