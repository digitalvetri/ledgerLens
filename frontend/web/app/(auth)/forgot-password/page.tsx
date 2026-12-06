import { Suspense } from 'react';
import { ForgotForm } from '@ledgerlens/modules/auth/ui/forms';

export const metadata = { title: 'Reset password' };

export default function Page() {
  return (
    <Suspense>
      <ForgotForm />
    </Suspense>
  );
}
