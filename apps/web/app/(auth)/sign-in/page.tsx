import { Suspense } from 'react';
import { SignInForm } from '@/components/auth/forms';
import { env } from '@/lib/env';

export const metadata = { title: 'Sign in' };
export const dynamic = 'force-dynamic';

export default function Page() {
  return (
    <Suspense>
      <SignInForm google={!!env().GOOGLE_CLIENT_ID} />
    </Suspense>
  );
}
