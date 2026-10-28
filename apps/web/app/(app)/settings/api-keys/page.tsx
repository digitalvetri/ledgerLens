import { requireFirm } from '@/lib/context';
import { usageFor } from '@/lib/usage';
import { ApiKeysForm } from '@/components/settings/api-keys-form';

export const metadata = { title: 'API keys' };
export const dynamic = 'force-dynamic';

export default async function Page() {
  const c = await requireFirm('read', '/settings/api-keys');
  const u = await c.db((tx) => usageFor(tx, c.firmId));
  return (
    <ApiKeysForm
      readOnly={!c.can('manage_settings')}
      state={{ anthropicHint: c.firm.anthropicKeyHint, anthropicVerifiedAt: c.firm.anthropicKeyVerifiedAt?.toISOString() ?? null, resendHint: c.firm.resendKeyHint, emailFrom: c.firm.emailFrom, awaitingKey: u.awaitingKey }}
    />
  );
}
