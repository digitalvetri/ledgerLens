import { Suspense } from 'react';
import { SignUpForm } from '@ledgerlens/modules/auth/ui/forms';

export const metadata = { title: 'Create your account' };
export const dynamic = 'force-dynamic';

export default function Page() {
  return (
    <Suspense>
      <SignUpForm />
    </Suspense>
  );
}
