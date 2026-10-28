import { Suspense } from 'react';
import { SignUpForm } from '@/components/auth/forms';
import { env } from '@/lib/env';

export const metadata = { title: 'Create your account' };
export const dynamic = 'force-dynamic';

export default function Page() {
  return (
    <Suspense>
      <SignUpForm google={!!env().GOOGLE_CLIENT_ID} />
    </Suspense>
  );
}
