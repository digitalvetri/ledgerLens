import { lookup as dnsLookup } from 'node:dns';
import { BlockList, isIP } from 'node:net';
import { Agent, fetch as undiciFetch } from 'undici';

/** Largest answer taken from a connected project in one request. */
const MAX_ANSWER_BYTES = 140 * 1024 * 1024;

const inside = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]] as const) inside.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [['::', 128], ['::1', 128], ['64:ff9b::', 96], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]] as const) inside.addSubnet(net, bits, 'ipv6');

/** An address inside this server or its private network. */
export function isPrivateAddress(ip: string): boolean {
  const kind = isIP(ip);
  return kind === 0 || inside.check(ip, kind === 6 ? 'ipv6' : 'ipv4');
}

/**
 * Only a PC running the app for itself sets MCP_ALLOW_PRIVATE=1 (the other project is on the same PC). On a shared
 * server a connection must never reach the server's own network: any company can type an address here.
 */
export const privateAllowed = () => process.env.MCP_ALLOW_PRIVATE === '1';

/** Checks the address a person typed; returns it cleaned, or the reason it cannot be used. */
export function checkAddress(raw: string): { ok: true; url: string } | { ok: false; error: string } {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return { ok: false, error: 'Enter the full MCP address, for example https://project.example.com/mcp' };
  }
  if (u.username || u.password) return { ok: false, error: 'Put the key in the Key box, not in the address' };
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && privateAllowed())) return { ok: false, error: 'The address must start with https://' };
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (!privateAllowed() && ((isIP(host) && isPrivateAddress(host)) || /(^|\.)localhost$/i.test(host))) return { ok: false, error: 'This address is inside a private network. Use the project’s public https address.' };
  u.hash = '';
  return { ok: true, url: u.toString() };
}

let agent: Agent | undefined;
/** The address is checked again when the connection opens, on the very IP used, so a name cannot switch to a private one. */
const guarded = () =>
  (agent ??= new Agent({
    maxResponseSize: MAX_ANSWER_BYTES,
    connect: {
      timeout: 10_000,
      lookup: (host, opts, cb) =>
        dnsLookup(host, { ...opts, all: true }, (err, found) => {
          if (err) return cb(err, '', 4);
          if (!privateAllowed() && found.some((a) => isPrivateAddress(a.address))) return cb(Object.assign(new Error('private address'), { code: 'EPRIVATE' }), '', 4);
          if (opts.all) return (cb as unknown as (e: null, a: typeof found) => void)(null, found);
          cb(null, found[0]!.address, found[0]!.family);
        }),
    },
  }));

/** fetch for MCP: every request is checked, and redirects are not followed (the key must not travel elsewhere). */
export const mcpFetch = (async (input: string | URL, init?: RequestInit) => {
  const ok = checkAddress(String(input));
  if (!ok.ok) throw new Error(ok.error);
  return undiciFetch(ok.url, { ...(init as object), redirect: 'manual', dispatcher: guarded() });
}) as unknown as typeof fetch;
