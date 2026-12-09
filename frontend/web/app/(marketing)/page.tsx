import Link from 'next/link';
import { FileSpreadsheet, History, Landmark, MapPin, ScanSearch, ShieldCheck } from 'lucide-react';
import { brand } from '@ledgerlens/config/brand';
import { FeedMock } from '@ledgerlens/modules/marketing/ui/feed-mock';
import { LicenceSection } from '@ledgerlens/modules/marketing/ui/licence-section';

export const metadata = { title: { absolute: `${brand.name} — WhatsApp UPI screenshots to a reconciled ledger` }, description: 'Add one number to your client’s WhatsApp group. Every UPI screenshot is read, validated, de-duplicated, matched to the bank statement and exported to Excel.' };
export const revalidate = 3600;

const STEPS = [
  ['Connect a number', 'Link a dedicated WhatsApp number by scanning a QR code.'],
  ['Map groups', 'Add it to each client’s bookkeeping group. Each group gets its own ledger.'],
  ['Review exceptions', 'Clean screenshots go straight to the ledger. Only uncertain ones need you.'],
  ['Export', 'Reconcile with the bank statement and download one Excel per group.'],
];
const TRUST = [
  [ScanSearch, 'Image evidence', 'The original screenshot sits behind every row — one click from Excel.'],
  [History, 'Edit history', 'Every change is recorded: who, what, when.'],
  [Landmark, 'Bank reconciliation', 'Screenshots with no bank entry are flagged — fake, failed or other-account payments surface.'],
  [ShieldCheck, 'Duplicate UTR detection', 'The same payment forwarded twice is caught by UTR and by image.'],
  [MapPin, 'Data stored in India', 'Hosting and storage in an India region. DPDP-ready retention controls.'],
  [FileSpreadsheet, 'Excel your auditors expect', 'Indian number format, UTR as text, Summary and Exceptions sheets.'],
] as const;

export default function Landing() {
  return (
    <>
      <div className="bg-[radial-gradient(60%_60%_at_80%_0%,var(--gold-tint),transparent_70%)]">
      <section className="mx-auto grid max-w-[1200px] gap-12 px-4 pb-16 pt-14 sm:px-6 lg:grid-cols-[1.05fr_1fr] lg:items-center lg:pt-24">
        <div>
          <h1 className="text-[36px] font-semibold leading-[1.05] tracking-[-0.02em] sm:text-[56px]">
            Add one number to your client&apos;s WhatsApp group.
            <span className="block text-text-3">Get a reconciled ledger at month end.</span>
          </h1>
          <p className="mt-6 max-w-xl text-[17px] leading-relaxed text-text-2">
            UPI screenshots → amount, UTR, parties → verified, de-duplicated, bank-matched, exported to Excel. Built for auditors and CA firms.
          </p>
          <div className="mt-8 hidden flex-wrap gap-3 sm:flex">
            <Link href="/sign-up" className="inline-flex h-12 items-center rounded-[var(--radius-sm)] bg-gold px-6 text-[15px] font-medium text-on-brand hover:brightness-105">Get started</Link>
            <Link href="#how" className="inline-flex h-12 items-center rounded-[var(--radius-sm)] border border-line-strong bg-surface px-6 text-[15px] font-medium hover:bg-surface-2">See how it works ▸</Link>
          </div>
          <p className="mt-4 text-[13px] text-text-3">One-time licence · Your own AI key · Set up in under 5 minutes</p>
        </div>
        <FeedMock />
      </section>
      </div>

      <section id="how" className="border-y border-line bg-surface">
        <div className="mx-auto max-w-[1200px] px-4 py-16 sm:px-6">
          <h2 className="text-[28px] font-semibold tracking-tight">How it works</h2>
          <ol className="mt-8 grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
            {STEPS.map(([t, d], i) => (
              <li key={t} className="flex flex-col gap-2">
                <span className="num grid size-8 place-items-center rounded-full border border-line-strong text-sm">{i + 1}</span>
                <h3 className="text-[17px] font-semibold">{t}</h3>
                <p className="text-[15px] text-text-2">{d}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="mx-auto max-w-[1200px] px-4 py-16 sm:px-6">
        <h2 className="text-[28px] font-semibold tracking-tight">Why auditors trust it</h2>
        <p className="mt-2 max-w-2xl text-text-2">Not just OCR. Every number is traceable to its evidence, and nothing uncertain enters the ledger silently.</p>
        <ul className="mt-8 grid gap-px overflow-hidden rounded-[var(--radius-lg)] border border-line bg-line sm:grid-cols-2 lg:grid-cols-3">
          {TRUST.map(([Icon, t, d]) => (
            <li key={t} className="flex flex-col gap-2 bg-surface p-6">
              <Icon size={20} strokeWidth={1.5} className="text-text-2" aria-hidden />
              <h3 className="font-semibold">{t}</h3>
              <p className="text-[15px] text-text-2">{d}</p>
            </li>
          ))}
        </ul>
      </section>

      <section className="border-t border-line bg-surface">
        <div className="mx-auto max-w-[1200px] px-4 py-16 sm:px-6">
          <h2 className="mb-8 text-center text-[28px] font-semibold tracking-tight">Pricing</h2>
          <LicenceSection />
        </div>
      </section>

      <section className="mx-auto max-w-[800px] px-4 py-16 sm:px-6">
        <h2 className="text-[28px] font-semibold tracking-tight">An honest note about WhatsApp</h2>
        <p className="mt-4 text-[15px] leading-relaxed text-text-2">
          {brand.name} connects as a WhatsApp linked device. This is not Meta&apos;s official Business API, and WhatsApp may restrict or ban the linked number. That is why we require a
          dedicated number — never your personal or main business number — keep bot activity off by default, and make re-linking a new number take minutes without losing any history.
        </p>
        <Link href="/faq" className="mt-4 inline-block text-sm underline underline-offset-2">Read the FAQ</Link>
      </section>

      {/* Mobile sticky CTA */}
      <div className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-bg/95 p-3 backdrop-blur sm:hidden">
        <Link href="/sign-up" className="flex h-12 items-center justify-center rounded-[var(--radius-sm)] bg-gold text-[15px] font-medium text-on-brand">Get started</Link>
      </div>
      <div className="h-20 sm:hidden" />
    </>
  );
}
