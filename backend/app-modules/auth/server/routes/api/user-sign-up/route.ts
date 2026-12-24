import { APIError } from 'better-auth/api';
import { z } from 'zod';
import { appDb, eq, user } from '@ledgerlens/db';
import { rateLimit } from '@ledgerlens/server';
import { createUserBusiness } from '../../../../../owner/server/create-business';
import { HttpError, route } from '../../../../../shared/server/context';
import { auth } from '../../../auth';

const schema = z.object({
  name: z.string().trim().min(2, 'Enter your name').max(120),
  businessName: z.string().trim().min(2, 'Enter your business name').max(120),
  email: z.email('Enter a valid email').toLowerCase(),
  password: z.string().min(10, 'The password needs at least 10 characters').max(128),
});

/**
 * "User" on the sign-in page creates their own account: always a User login with its one business, never a company.
 * It works straight away (no approval); a platform admin can ban the user or suspend the account later.
 */
export const POST = route(async (req: Request) => {
  const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'local';
  if (!(await rateLimit(`user-sign-up:${ip}`, 10, 3600))) throw new HttpError(429, 'Too many attempts. Try again later.');
  const p = schema.safeParse(await req.json().catch(() => null));
  if (!p.success) throw new HttpError(400, p.error.issues[0]?.message ?? 'Check the form');
  const b = p.data;
  const [taken] = await appDb().select({ id: user.id }).from(user).where(eq(user.email, b.email));
  if (taken) throw new HttpError(409, 'An account with this email already exists. Sign in instead.');
  let userId: string;
  try {
    userId = (await auth.api.signUpEmail({ headers: req.headers, body: { name: b.name, email: b.email, password: b.password } })).user.id;
  } catch (e) {
    if (e instanceof APIError) throw new HttpError(400, e.body?.message ?? 'Could not create the account');
    throw e;
  }
  try {
    await appDb().update(user).set({ approvalStatus: 'approved' }).where(eq(user.id, userId));
    await createUserBusiness({ userId, userName: b.name, email: b.email, businessName: b.businessName, actorUserId: userId, action: 'user.sign_up' });
  } catch (e) {
    await appDb().delete(user).where(eq(user.id, userId)); // never an account without its business
    throw e;
  }
  return Response.json({ ok: true }, { status: 201 });
});
