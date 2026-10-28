import { SettingsNav } from '@/components/settings/nav';

export default function SettingsLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <h1 className="pb-4 text-2xl font-semibold">Settings</h1>
      <SettingsNav />
      <div className="pt-5">{children}</div>
    </>
  );
}
