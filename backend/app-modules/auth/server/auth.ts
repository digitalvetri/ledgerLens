import 'server-only';
import { hash, verify } from '@node-rs/argon2';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { nextCookies } from 'better-auth/next-js';
import { admin, magicLink, twoFactor } from 'better-auth/plugins';
import { appDb, account, session, twoFactor as twoFactorTable, user, verification } from '@ledgerlens/db';
import { brand } from '@ledgerlens/config/brand';
import { redis, sendEmail } from '@ledgerlens/server';
import { env } from '../../shared/server/env';
import { emails } from './emails/templates';

const e = env();

export const auth = betterAuth({
  appName: brand.name,
  baseURL: e.APP_URL,
  secret: e.BETTER_AUTH_SECRET,
  database: drizzleAdapter(appDb(), {
    provider: 'pg',
    schema: { user, session, account, verification, twoFactor: twoFactorTable },
  }),
  emailAndPassword: {
    enabled: true,
    minPasswordLength: 10,
    autoSignIn: true,
    // No session until the address is confirmed, so nobody can hold an account in someone else's email.
    requireEmailVerification: true,
    // §15: argon2id
    password: {
      hash: (pw) => hash(pw, { algorithm: 2 /* Algorithm.Argon2id */, memoryCost: 19456, timeCost: 2, parallelism: 1 }),
      verify: ({ hash: h, password }) => verify(h, password),
    },
    sendResetPassword: async ({ user: u, url }) => {
      await sendEmail({ to: [u.email], ...(await emails.auth('Reset your password', 'Use the link below to choose a new password.', url, 'Reset password')) });
    },
  },
  emailVerification: {
    sendOnSignUp: true,
    // An unconfirmed account that signs in with the right password gets a fresh link.
    sendOnSignIn: true,
    autoSignInAfterVerification: true,
    expiresIn: 60 * 60 * 24,
    sendVerificationEmail: async ({ user: u, url }) => {
      await sendEmail({ to: [u.email], ...(await emails.auth('Confirm your email', `Click the button to confirm this email address for your ${brand.name} account. The link works for 24 hours.`, url, 'Confirm email')) });
    },
    // Admins hear about a self-registered account only once its address is real.
    afterEmailVerification: async (u) => {
      const { getRegistrationToReview, notifyAdminsOfRegistration } = await import('./approval');
      const pending = await getRegistrationToReview(u.id);
      if (pending) await notifyAdminsOfRegistration(pending);
    },
  },
  socialProviders:
    e.GOOGLE_CLIENT_ID && e.GOOGLE_CLIENT_SECRET
      ? { google: { clientId: e.GOOGLE_CLIENT_ID, clientSecret: e.GOOGLE_CLIENT_SECRET } }
      : {},
  user: {
    additionalFields: {
      theme: { type: 'string', required: false, defaultValue: 'system', input: false },
      approvalStatus: { type: 'string', required: false, defaultValue: 'approved', input: false },
    },
  },
  session: {
    expiresIn: 60 * 60 * 24 * 14,
    updateAge: 60 * 60 * 24, // rotate daily
    cookieCache: { enabled: true, maxAge: 60 },
  },
  secondaryStorage: {
    get: (k) => redis().get(`ll:auth:${k}`),
    set: async (k, v, ttl) => {
      if (ttl) await redis().set(`ll:auth:${k}`, v, 'EX', ttl);
      else await redis().set(`ll:auth:${k}`, v);
    },
    delete: async (k) => {
      await redis().del(`ll:auth:${k}`);
    },
    getAndDelete: (k) => redis().getdel(`ll:auth:${k}`),
    increment: async (k, ttl) => {
      const key = `ll:auth:${k}`;
      const n = await redis().incr(key);
      if (n === 1) await redis().expire(key, ttl);
      return n;
    },
  },
  rateLimit: {
    enabled: e.NODE_ENV !== 'test',
    storage: 'secondary-storage',
    window: 60,
    max: 100,
    // §15: 5/min on login. Better Auth keys rules by IP+path; the email dimension is added in /api/auth/[...all].
    customRules: { '/sign-in/email': { window: 60, max: 5 }, '/sign-in/magic-link': { window: 60, max: 5 }, '/two-factor/verify-totp': { window: 60, max: 5 } },
  },
  advanced: { ipAddress: { ipAddressHeaders: ['x-forwarded-for', 'x-real-ip'] }, useSecureCookies: e.APP_URL.startsWith('https') },
  databaseHooks: {
    user: {
      create: {
        // Public self-registration needs platform-admin approval (bootstrap SUPERADMIN_EMAILS excepted).
        // Accounts created by admins / organization owners are approved by the code that creates them.
        before: async (u) => {
          const boot = e.SUPERADMIN_EMAILS.includes(String(u.email).toLowerCase());
          return { data: { ...u, approvalStatus: boot ? 'approved' : 'pending' } };
        },
        after: async (u) => {
          // Not confirmed yet: afterEmailVerification tells the admins. Google and magic-link accounts arrive confirmed.
          if ((u as { approvalStatus?: string }).approvalStatus !== 'pending' || !u.emailVerified) return;
          const { notifyAdminsOfRegistration } = await import('./approval');
          await notifyAdminsOfRegistration({ name: u.name, email: u.email });
        },
      },
    },
    session: {
      create: {
        after: async (s) => {
          const { logLogin, promoteBootstrapAdmin } = await import('./audit-login');
          await promoteBootstrapAdmin(s.userId);
          await logLogin(s.userId, s.ipAddress ?? null);
        },
      },
    },
  },
  plugins: [
    magicLink({
      expiresIn: 60 * 15,
      sendMagicLink: async ({ email, url }) => {
        await sendEmail({ to: [email], ...(await emails.auth(`Sign in to ${brand.name}`, 'Click the button to sign in. The link expires in 15 minutes.', url, 'Sign in')) });
      },
    }),
    twoFactor({ issuer: brand.name }),
    // Platform user management (Users area of /admin). role 'admin' = Capnero platform admin; firm roles are separate.
    admin({ defaultRole: 'user', adminRoles: ['admin'], bannedUserMessage: 'This account is disabled. Contact your Capnero administrator.' }),
    nextCookies(),
  ],
});

export type Session = typeof auth.$Infer.Session;
