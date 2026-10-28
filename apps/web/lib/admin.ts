import 'server-only';
import { notFound } from 'next/navigation';
import { getSession, HttpError, isSuperAdmin } from './context';

/** Super-admin gate (DigitalVetri only, §2.2). Unauthorised users get a 404 — the console is never revealed. */
export async function requireSuperAdmin() {
  const s = await getSession();
  if (!s || !isSuperAdmin(s.user.email)) notFound();
  return s;
}
export async function apiSuperAdmin() {
  const s = await getSession();
  if (!s || !isSuperAdmin(s.user.email)) throw new HttpError(404, 'not found');
  return s;
}
