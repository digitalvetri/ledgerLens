import { Suspense } from 'react';
import { TwoFactorForm } from '@/components/auth/forms';

export const metadata = { title: 'Two-factor authentication' };

export default function Page() {
  return (
    <Suspense>
      <TwoFactorForm />
    </Suspense>
  );
}
