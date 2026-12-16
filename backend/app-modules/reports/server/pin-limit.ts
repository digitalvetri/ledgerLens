import { hashShareToken, rateLimit, redis } from '@ledgerlens/server';

const QUARTER = 15 * 60;
const DAY = 24 * 60 * 60;

/**
 * Limits PIN tries on a report link: 5 per 15 minutes from one address, and for the link as a whole 20 per 15 minutes
 * and 100 a day, because a 4-digit PIN could otherwise be guessed from many addresses.
 * Null = locked. Otherwise call `correct()` once the PIN is right, so a client's own visits never use up the link's tries.
 */
export async function takePinTry(token: string, ip: string): Promise<{ correct: () => Promise<void> } | null> {
  const link = `share-pin:${hashShareToken(token).slice(0, 16)}`;
  // The address first: one blocked address cannot use up the whole link.
  if (!(await rateLimit(`${link}:${ip}`, 5, QUARTER))) return null;
  if (!(await rateLimit(`${link}:all`, 20, QUARTER)) || !(await rateLimit(`${link}:day`, 100, DAY))) return null;
  return {
    correct: async () => {
      await Promise.all([redis().decr(`ll:rl:${link}:all`), redis().decr(`ll:rl:${link}:day`)]);
    },
  };
}
