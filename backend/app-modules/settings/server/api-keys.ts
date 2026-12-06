import 'server-only';

export type KeyCheck = { ok: true; detail: string } | { ok: false; error: string };

/** Live check against Anthropic: listing models needs a valid key and costs nothing. */
export async function verifyAnthropicKey(key: string): Promise<KeyCheck> {
  if (!/^sk-ant-[A-Za-z0-9_-]{20,}$/.test(key)) return { ok: false, error: 'That does not look like an Anthropic API key (it starts with sk-ant-).' };
  if (process.env.EXTRACTOR === 'mock') return { ok: true, detail: 'format ok (not checked online: EXTRACTOR=mock)' };
  try {
    const r = await fetch('https://api.anthropic.com/v1/models?limit=1', {
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      signal: AbortSignal.timeout(10_000),
    });
    if (r.status === 401 || r.status === 403) return { ok: false, error: 'Anthropic rejected this key. Check it in console.anthropic.com → API keys.' };
    if (!r.ok) return { ok: false, error: `Anthropic returned ${r.status}. Try again in a minute.` };
    return { ok: true, detail: 'verified with Anthropic' };
  } catch {
    return { ok: false, error: 'Could not reach Anthropic to check the key. Try again.' };
  }
}

/** Live check against Resend (lists domains; read-only). */
export async function verifyResendKey(key: string): Promise<KeyCheck> {
  if (!/^re_[A-Za-z0-9_]{10,}$/.test(key)) return { ok: false, error: 'That does not look like a Resend API key (it starts with re_).' };
  if (process.env.EMAIL_PROVIDER !== 'resend' && process.env.NODE_ENV !== 'production') return { ok: true, detail: 'format ok (not checked online in local dev)' };
  try {
    const r = await fetch('https://api.resend.com/domains', { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10_000) });
    if (r.status === 401 || r.status === 403) return { ok: false, error: 'Resend rejected this key.' };
    return r.ok ? { ok: true, detail: 'verified with Resend' } : { ok: false, error: `Resend returned ${r.status}.` };
  } catch {
    return { ok: false, error: 'Could not reach Resend to check the key.' };
  }
}

export const hint = (key: string) => `…${key.slice(-4)}`;
