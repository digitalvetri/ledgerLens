import { LicenceSection } from '@ledgerlens/modules/marketing/ui/licence-section';

export const metadata = { title: 'Pricing', description: 'One-time licence for CA firms and auditors. Screenshots are read with your own AI key — no subscription, no per-screenshot fees.' };

export default function PricingPage() {
  return (
    <div className="mx-auto max-w-[1200px] px-4 py-14 sm:px-6">
      <h1 className="text-center text-[36px] font-semibold tracking-[-0.02em]">Pricing</h1>
      <p className="mx-auto mb-10 mt-3 max-w-xl text-center text-[17px] text-text-2">Buy it once. Bring your own AI key, so you only pay the AI provider for what you actually use.</p>
      <LicenceSection />
    </div>
  );
}
