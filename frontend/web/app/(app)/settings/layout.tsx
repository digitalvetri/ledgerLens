import { PageHeader } from '@ledgerlens/ui';
import { SettingsNav } from '@ledgerlens/modules/settings/ui/nav';

export default function SettingsLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <PageHeader title="Settings" meta="Your firm, team, WhatsApp connection and security — all in one place." />
      <SettingsNav />
      <div className="pt-5">{children}</div>
    </>
  );
}
