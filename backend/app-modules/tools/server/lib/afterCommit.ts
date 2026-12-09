/**
 * Work that must wait until the request's database transaction has committed — a tool run reads the job row the
 * request just wrote, from its own transaction. Outside a request (scripts, tests calling a service) it runs on the
 * next tick.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

const pending = new AsyncLocalStorage<(() => void)[]>();

export function afterCommit(fn: () => void): void {
  const q = pending.getStore();
  if (q) q.push(fn);
  else setImmediate(fn);
}

/** Runs `fn` collecting after-commit tasks into `tasks` (the caller starts them once `fn` has committed). */
export function collectAfterCommit<T>(tasks: (() => void)[], fn: () => Promise<T>): Promise<T> {
  return pending.run(tasks, fn);
}
