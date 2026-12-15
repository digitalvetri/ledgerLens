// Book converter → Documents: the tools' Documents screen, showing only the converter's files.
// Plain .jsx for the same reason as tools/[[...path]]/page.jsx.
import { ToolsApp } from '@ledgerlens/modules/tools/ui/app';

export const metadata = { title: 'Book converter documents' };

export default function BookConverterDocumentsPage() {
  return <ToolsApp />;
}
