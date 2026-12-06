import { Suspense } from 'react';
import { TwoFactorForm } from '@ledgerlens/modules/auth/ui/forms';

export const metadata = { title: 'Two-factor authentication' };

export default function Page() {
  return (
    <Suspense>
      <TwoFactorForm />
    </Suspense>
  );
}
