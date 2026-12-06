import 'server-only';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { system } from '@ledgerlens/db';
import { promoteBootstrapAdmin } from '../../auth/server/audit-login';
import { getSession, HttpError, isSuperAdmin } from '../../shared/server/context';

/** Platform admin gate. Non-admins get a 404 — the admin area is never revealed. */
export async function requireSuperAdmin() {
  const s = await getSession();
  if (!s || !isSuperAdmin(s.user)) notFound();
  if (s.user.role !== 'admin') await promoteBootstrapAdmin(s.user.id); // env bootstrap admins get the DB role too
  return s;
}

export async function apiSuperAdmin() {
  const s = await getSession();
  if (!s || !isSuperAdmin(s.user)) throw new HttpError(404, 'not found');
  if (s.user.role !== 'admin') await promoteBootstrapAdmin(s.user.id);
  return s;
}

/** Headers to call Better Auth admin endpoints as the current admin. */
export const authHeaders = async () => new Headers(await headers());

export const platformAudit = system.platformAudit;

/** Better Auth API errors carry a message in body; surface it as an HttpError. */
export async function ba<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (e) {
    const err = e as { status?: number | string; statusCode?: number; body?: { message?: string }; message?: string };
    const status = typeof err.statusCode === 'number' ? err.statusCode : 400;
    throw new HttpError(status >= 400 && status < 600 ? status : 400, err.body?.message ?? err.message ?? 'request failed');
  }
}
