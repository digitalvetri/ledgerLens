import { Suspense } from 'react';
import { SignUpForm } from '@ledgerlens/modules/auth/ui/forms';
import { env } from '@ledgerlens/modules/shared/server/env';

export const metadata = { title: 'Create your account' };
export const dynamic = 'force-dynamic';

export default function Page() {
  return (
    <Suspense>
      <SignUpForm google={!!env().GOOGLE_CLIENT_ID} />
    </Suspense>
  );
}
