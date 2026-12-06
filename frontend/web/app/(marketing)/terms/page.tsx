import { Prose } from '@ledgerlens/modules/marketing/ui/prose';

export const metadata = { title: 'Terms of Service' };

export default function TermsPage() {
  return (
    <Prose title="Terms of Service" lede="Placeholder — to be reviewed by counsel before launch (§15).">
      <h2>1. The service</h2>
      <p>LedgerLens reads payment screenshots shared in WhatsApp groups you connect and organises them into ledgers for bookkeeping. You are responsible for having your clients&apos; consent to process their payment evidence.</p>
      <h2>2. WhatsApp linked-device risk</h2>
      <p><strong>LedgerLens connects as a WhatsApp linked device. This is not Meta&apos;s official Business API; WhatsApp may restrict or ban the linked number.</strong> You must use a dedicated number, never a personal or primary business number. LedgerLens is not liable for any restriction WhatsApp places on a number.</p>
      <h2>3. Accuracy</h2>
      <p>Extraction is automated and validated, but you remain responsible for reviewing flagged items and for the final ledger.</p>
      <h2>4. Licence and third-party costs</h2>
      <p>LedgerLens is sold as a one-time licence. AI extraction runs on your own Anthropic API account, and optional email on your own Resend account; those providers bill you directly under their terms. You are responsible for keeping your keys valid and secure.</p>
      <h2>5. Data</h2>
      <p>You own your data. See the Privacy Policy for processing, retention and deletion.</p>
    </Prose>
  );
}
