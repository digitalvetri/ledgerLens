import Link from 'next/link';
import { Check } from 'lucide-react';
import { brand } from '@ledgerlens/config/brand';

const INCLUDED = [
  'Unlimited clients, WhatsApp groups and team members',
  'Capture, review, bank reconciliation and Excel exports',
  'Scheduled exports, thumbnails, audit trail, 2FA',
  'Your data stays in your account; export everything any time',
];

/** One-time licence + bring-your-own AI key. Prices are not hard-coded here — set the label in brand.ts. */
export function LicenceSection() {
  return (
    <div className="mx-auto grid max-w-4xl gap-4 md:grid-cols-2">
      <div className="flex flex-col gap-4 rounded-[var(--radius-lg)] border border-gold bg-surface p-6 shadow-[var(--shadow-card)]">
        <h3 className="text-lg font-semibold">{brand.licence.priceLabel}</h3>
        <p className="text-[15px] text-text-2">{brand.licence.priceNote}</p>
        <ul className="flex flex-col gap-2 text-sm text-text-2">
          {INCLUDED.map((f) => (
            <li key={f} className="flex items-start gap-2">
              <Check size={16} strokeWidth={1.5} className="mt-0.5 shrink-0 text-ok" /> {f}
            </li>
          ))}
        </ul>
        <a href={`mailto:${brand.salesEmail}?subject=${encodeURIComponent(`${brand.name} licence`)}`} className="mt-auto flex h-11 items-center justify-center rounded-[var(--radius-sm)] bg-gold text-sm font-medium text-on-brand shadow-sm">
          Talk to us
        </a>
      </div>
      <div className="flex flex-col gap-4 rounded-[var(--radius-lg)] border border-line bg-surface p-6">
        <h3 className="text-lg font-semibold">Running cost: your own AI key</h3>
        <p className="text-[15px] text-text-2">
          Screenshots are read by Claude through <strong className="text-text">your firm&apos;s own Anthropic account</strong>. You add the API key once in Settings and Anthropic bills you directly for what you use — typically well under ₹1 per screenshot. We never mark it up.
        </p>
        <p className="text-[15px] text-text-2">Optionally add a Resend key to send invites and month-end exports from your own email domain.</p>
        <Link href="/faq" className="mt-auto text-sm underline underline-offset-2">How it works →</Link>
      </div>
    </div>
  );
}
