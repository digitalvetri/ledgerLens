// Books: a 1:1 copy of the AuditOS bookkeeping company workspace, separate from Data entry (same books data).
// Plain .jsx for the same reason as data-entry/[[...path]]/page.jsx.
import { AuditosBooksApp } from '@ledgerlens/modules/data-entry/ui-auditos/app';

export const metadata = { title: 'Books' };

export default function AuditosBooksPage() {
  return <AuditosBooksApp />;
}
