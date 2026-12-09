// Tools & Converters: the source project's Tools screens; every /tools/* address is handled by the screens' own router.
// Plain .jsx for the same reason as data-entry/[[...path]]/page.jsx (type-checked by backend/app-modules/tools/tsconfig.json).
import { ToolsApp } from '@ledgerlens/modules/tools/ui/app';

export const metadata = { title: 'Tools & Converters' };

export default function ToolsPage() {
  return <ToolsApp />;
}
