import { brand } from '@ledgerlens/config/brand';
import { KitBody } from '@ledgerlens/modules/shared/ui/ui-kit';

export const metadata = { title: 'UI kit', robots: { index: false } };

/** §13.5 component inventory, rendered in light and dark side by side (Gate 1). */
export default function UiKitPage() {
  return (
    <main id="main" className="min-h-dvh bg-bg">
      <header className="border-b border-line px-4 py-4 sm:px-6">
        <h1 className="text-2xl font-semibold">{brand.name} · Sovereign UI kit</h1>
        <p className="text-[13px] text-text-3">One gold accent per screen. Ink, paper, hairlines.</p>
      </header>
      <div className="grid xl:grid-cols-2">
        <section data-theme="light" aria-label="Light theme" className="bg-bg p-4 text-text sm:p-6">
          <KitBody theme="light" />
        </section>
        <section data-theme="dark" aria-label="Dark theme" className="bg-bg p-4 text-text sm:p-6">
          <KitBody theme="dark" />
        </section>
      </div>
    </main>
  );
}
