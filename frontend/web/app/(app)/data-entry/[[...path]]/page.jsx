// Data entry: the AuditOS bookkeeping screens; every /data-entry/* address is handled by the screens' own router.
// Plain .jsx on purpose: Data entry is type-checked by its own tsconfig (backend/app-modules/data-entry/tsconfig.json,
// AuditOS's compiler options) as part of `pnpm typecheck`, not a second time under the web app's stricter options.
import { DataEntryApp } from '@ledgerlens/modules/data-entry/ui/app';

export const metadata = { title: 'Data entry' };

export default function DataEntryPage() {
  return <DataEntryApp />;
}
