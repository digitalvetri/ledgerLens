import { requireFirm } from '@ledgerlens/modules/shared/server/context';
import { usageFor } from '@ledgerlens/modules/settings/server/usage';
import { ApiKeysForm } from '@ledgerlens/modules/settings/ui/api-keys-form';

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
