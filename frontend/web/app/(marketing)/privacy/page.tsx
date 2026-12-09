import { Prose } from '@ledgerlens/modules/marketing/ui/prose';

export const metadata = { title: 'Privacy Policy' };

export default function PrivacyPage() {
  return (
    <Prose title="Privacy Policy" lede="Placeholder aligned to the Digital Personal Data Protection Act, 2023 — to be reviewed by counsel before launch.">
      <h2>What we process</h2>
      <p>Images posted in WhatsApp groups you map (payment screenshots), the sender&apos;s WhatsApp display name and — where WhatsApp shares it — phone number, and the payment details read from each image. Account data for your team members.</p>
      <h2>Purpose limitation</h2>
      <p>Bookkeeping and audit only: building ledgers, reconciling with bank statements, and exports for your firm. We do not sell data or use it for advertising.</p>
      <h2>Sub-processors</h2>
      <ul>
        <li>Anthropic (AI extraction of payment details from screenshots), under the firm’s own API account and its Anthropic terms</li>
        <li>Cloud hosting and object storage in an India region</li>
        <li>Resend (transactional email) — the platform sender, or the firm’s own Resend account if configured</li>
      </ul>
      <h2>Retention</h2>
      <p>Your firm chooses how long screenshot images are kept (6, 12, 24 months or 7 years). Ledger records are kept for the life of your account. Backups expire after 30 days.</p>
      <h2>Your rights</h2>
      <p>Firm owners can export all data and request deletion of the account at any time. Individuals can contact the firm that collected their data, or write to privacy@ledgerlens.in.</p>
      <h2>Breach notification</h2>
      <p>We notify affected firms and the Data Protection Board as required by law. Our internal runbook is in backend/docs/runbooks.</p>
    </Prose>
  );
}
