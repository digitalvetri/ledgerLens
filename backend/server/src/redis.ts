import { Redis } from 'ioredis';

const g = globalThis as unknown as { __llRedis?: Redis; __llSub?: Redis };

/** Shared command connection (maxRetriesPerRequest=null as BullMQ requires). */
export function redis(): Redis {
  g.__llRedis ??= new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379', { maxRetriesPerRequest: null });
  return g.__llRedis;
}

export function newRedis(): Redis {
  return new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379', { maxRetriesPerRequest: null });
}

// ---------------------------------------------------------------- live events (SSE fan-out via pub/sub)
export type LiveEvent =
  | { type: 'capture'; captureId: string; status: string; transactionId?: string; reviewState?: string }
  | { type: 'wa'; connectionId: string; status: string; qr?: string | null; phone?: string | null }
  | { type: 'export'; exportId: string; status: string; done: number; total: number }
  | { type: 'recon'; statementId: string; status: string }
  | { type: 'usage'; captures: number; costMicroUsd: number }
  | { type: 'statement'; statementId: string; clientId: string; parseStatus: string }
  | { type: 'tally'; clientId: string; coverage?: number; missing?: number }
  /** Ledger → Books posted / cancelled / failed something for this client: open Books and Ledger pages reload their data. */
  | { type: 'books'; clientId: string; companyId?: string; posted: number; cancelled: number; failed: number }
  | { type: 'document'; clientId: string; documentId: string; status: string };

export const firmChannel = (firmId: string) => `ll:firm:${firmId}`;

export async function publish(firmId: string, ev: LiveEvent) {
  await redis().publish(firmChannel(firmId), JSON.stringify(ev));
}

/** Sliding-window-ish fixed-window rate limiter. Returns true if allowed. */
export async function rateLimit(key: string, limit: number, windowSec: number): Promise<boolean> {
  const k = `ll:rl:${key}`;
  const n = await redis().incr(k);
  if (n === 1) await redis().expire(k, windowSec);
  return n <= limit;
}
