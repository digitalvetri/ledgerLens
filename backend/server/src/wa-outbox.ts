import { createHash } from 'node:crypto';
import { redis } from './redis';

/**
 * Messages the app itself sends into a client's group (report link, "Ask in group", files) come back as the firm's
 * own messages. They are marked just before sending, by group and content, so the capture skips them; everything
 * else the firm's number writes in the group is read like any member's message. The mark lasts 10 minutes.
 */
const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
const keyOf = (groupJid: string, content: string) => `ll:wa-out:${groupJid}:${createHash('sha256').update(norm(content)).digest('hex').slice(0, 32)}`;

export async function markAppSending(groupJid: string, ...contents: (string | null | undefined)[]) {
  for (const c of contents) if (c && norm(c)) await redis().set(keyOf(groupJid, c), '1', 'EX', 600);
}

export async function isAppSent(groupJid: string, ...contents: (string | null | undefined)[]): Promise<boolean> {
  for (const c of contents) if (c && norm(c) && (await redis().exists(keyOf(groupJid, c)))) return true;
  return false;
}
