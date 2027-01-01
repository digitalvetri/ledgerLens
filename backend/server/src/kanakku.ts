/**
 * Talking to Kanakku (the CRM) for a User login: the settings, the one-time code and the read-only key. The key, codes
 * and the secret never reach a log, an address or an error message.
 */
import { decryptSecret, encryptSecret } from '@ledgerlens/core/crypto';
import { KANAKKU_ANSWERS } from '@ledgerlens/core/kanakku';

export interface KanakkuSettings { url: string; clientId: string; clientSecret: string; redirectUri: string }
/** null = one of the three settings is missing: the feature is switched off and hidden. */
export function kanakkuSettings(): KanakkuSettings | null {
  const url = process.env.KANAKKU_URL?.trim().replace(/\/+$/, ''), clientId = process.env.KANAKKU_CLIENT_ID?.trim(), clientSecret = process.env.KANAKKU_CLIENT_SECRET?.trim();
  if (!url || !clientId || !clientSecret) return null;
  return { url, clientId, clientSecret, redirectUri: `${(process.env.APP_URL ?? '').replace(/\/+$/, '')}/api/my/kanakku/callback` };
}

export const sealKey = (key: string) => encryptSecret(key, process.env.ENCRYPTION_KEY!);
export const openKey = (enc: string) => decryptSecret(enc, process.env.ENCRYPTION_KEY!);

export const KANAKKU_BUSY = 'Kanakku is busy. We will try again in a few minutes.';

/** What went wrong, in the terms of the shared rules. `status` 0 = no answer at all. */
export class KanakkuError extends Error {
  constructor(public status: number, public code: string | null, public retryAfterMs: number | null = null) {
    super(`Kanakku answered ${status || 'nothing'}${code ? ` (${code})` : ''}`);
  }
}

function retryAfter(r: Response): number | null {
  const h = r.headers.get('retry-after');
  if (!h) return null;
  const ms = /^\d+$/.test(h.trim()) ? Number(h) * 1000 : Date.parse(h) - Date.now();
  return Number.isFinite(ms) ? Math.min(Math.max(ms, 1000), 24 * 3_600_000) : null;
}

async function ask(path: string, init: RequestInit, timeoutMs = 30_000): Promise<Response> {
  const s = kanakkuSettings();
  if (!s) throw new KanakkuError(0, 'off');
  let r: Response;
  try {
    // Never followed elsewhere: the key goes to Kanakku only.
    r = await fetch(`${s.url}/api/public/connect${path}`, { ...init, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    throw new KanakkuError(0, null);
  }
  if (r.ok) return r;
  const body = (await r.json().catch(() => null)) as { code?: unknown } | null;
  throw new KanakkuError(r.status, typeof body?.code === 'string' ? body.code.slice(0, 40) : null, retryAfter(r));
}
/** An answer not in the agreed shape counts as no answer: tried again later, nothing is taken from it. */
async function read<T>(r: Response, shape: { safeParse(v: unknown): { success: true; data: T } | { success: false } }): Promise<T> {
  const p = shape.safeParse(await r.json().catch(() => null));
  if (!p.success) throw new KanakkuError(0, 'bad_answer');
  return p.data;
}
const bearer = (key: string) => ({ headers: { authorization: `Bearer ${key}` } });

export async function swapCode(code: string, verifier: string) {
  const s = kanakkuSettings();
  if (!s) throw new KanakkuError(0, 'off');
  const r = await ask('/token', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_id: s.clientId, client_secret: s.clientSecret, code, code_verifier: verifier, redirect_uri: s.redirectUri }) });
  const t = await read(r, KANAKKU_ANSWERS.token);
  return { key: t.access_token, business: t.business };
}
export const kanakkuBusiness = async (key: string) => read(await ask('/v1/business', bearer(key)), KANAKKU_ANSWERS.business);
export async function kanakkuChanges(key: string, from: string, cursor: string | null) {
  const q = new URLSearchParams({ from, limit: '200', ...(cursor ? { cursor } : {}) });
  return read(await ask(`/v1/changes?${q}`, bearer(key), 60_000), KANAKKU_ANSWERS.page);
}
export const kanakkuFile = async (key: string, id: string): Promise<Buffer> => {
  const r = await ask(`/v1/files/${encodeURIComponent(id)}`, bearer(key), 120_000);
  return Buffer.from(await r.arrayBuffer().catch(() => { throw new KanakkuError(0, null); }));
};
export const endKanakkuKey = async (key: string): Promise<void> => { await ask('/v1/revoke', { ...bearer(key), method: 'POST' }, 10_000); };
