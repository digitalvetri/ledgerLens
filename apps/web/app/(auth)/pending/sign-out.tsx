'use client';
import { Button } from '@ledgerlens/ui';
import { authClient } from '@/lib/auth-client';

export function SignOutButton() {
  return (
    <Button variant="secondary" onClick={async () => { await authClient.signOut(); window.location.href = '/sign-in'; }}>
      Sign out
    </Button>
  );
}
