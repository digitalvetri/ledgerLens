'use client';
import { createAuthClient } from 'better-auth/react';
import { adminClient, magicLinkClient, twoFactorClient } from 'better-auth/client/plugins';

export const authClient = createAuthClient({
  plugins: [
    magicLinkClient(),
    adminClient(),
    twoFactorClient({
      onTwoFactorRedirect() {
        window.location.href = '/sign-in/2fa' + window.location.search;
      },
    }),
  ],
});
