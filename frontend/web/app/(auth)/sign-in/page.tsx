import { Suspense } from 'react';
import { SignInForm } from '@ledgerlens/modules/auth/ui/forms';
import { env } from '@ledgerlens/modules/shared/server/env';

export const metadata = { title: 'Sign in' };
export const dynamic = 'force-dynamic';

export default function Page() {
  return (
    <Suspense>
      <SignInForm google={!!env().GOOGLE_CLIENT_ID} />
    </Suspense>
  );
}
