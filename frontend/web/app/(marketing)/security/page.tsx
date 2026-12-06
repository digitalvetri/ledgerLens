import { Prose } from '@ledgerlens/modules/marketing/ui/prose';

export const metadata = { title: 'Security', description: 'How LedgerLens protects your clients’ payment evidence: tenant isolation, encryption, India hosting, audit trails.' };

export default function SecurityPage() {
  return (
    <Prose title="Security" lede="Your clients' payment evidence is sensitive. Here is exactly how it is protected.">
      <h2>Tenant isolation, enforced twice</h2>
      <p>Every record carries your firm&apos;s id. Access is checked in the application and again by PostgreSQL row-level security, so a bug in one layer cannot expose another firm&apos;s data. The application&apos;s database role cannot bypass these policies.</p>
      <h2>Screenshots are private</h2>
      <p>Images live in a private bucket. They are only ever served through 5-minute signed links generated after a permission check. Links inside Excel files point to {`LedgerLens`} and require you to sign in — no storage URL is ever put in a file.</p>
      <h2>Encryption</h2>
      <ul>
        <li>TLS everywhere, with HSTS.</li>
        <li>Integration secrets (WhatsApp webhook secrets, group invite codes) are encrypted at rest with AES-256-GCM.</li>
        <li>Passwords are hashed with argon2id. Two-factor authentication (TOTP) is available and can be required for your whole firm.</li>
      </ul>
      <h2>Audit trail</h2>
      <p>Logins, approvals, edits, reconciliation changes, exports and settings changes are recorded in an append-only audit log, visible to your admins.</p>
      <h2>Data location and processing</h2>
      <p>Hosting and storage are in an India region. Screenshots are sent to Anthropic&apos;s API (a sub-processor) solely to read the payment details; they are not used to train models.</p>
      <h2>Retention and deletion</h2>
      <p>You choose how long screenshot images are kept (6, 12, 24 months or 7 years). Older images are deleted automatically every night; ledger rows are kept. You can export all your data or request account deletion at any time.</p>
      <h2>Backups</h2>
      <p>Encrypted nightly database backups are kept for 30 days in a separate bucket, and restores are tested weekly.</p>
      <h2>Reporting a vulnerability</h2>
      <p>Email security@ledgerlens.in. We respond within two working days.</p>
    </Prose>
  );
}
