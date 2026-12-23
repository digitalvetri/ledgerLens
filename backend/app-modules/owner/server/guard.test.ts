/** User login guard: /api/my is only for a firm of kind 'user'; /my pages send a firm login back to its dashboard. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ kind: 'user' as 'user' | 'firm' }));

vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
}));

vi.mock('../../shared/server/context', async () => {
  class HttpError extends Error {
    constructor(public status: number, message: string) {
      super(message);
    }
  }
  const ctx = () => ({
    firmId: 'f1',
    firm: { kind: state.kind },
    user: { id: 'u1', name: 'Meena', email: 'm@test.local' },
    db: async (fn: (tx: unknown) => unknown) => fn({}),
  });
  return { HttpError, apiFirm: async () => ctx(), requireFirm: async () => ctx() };
});

const { apiOwner, requireOwner } = await import('./owner');

describe('User login guard', () => {
  beforeEach(() => {
    state.kind = 'user';
  });
  it('a firm login gets 404 on /api/my and is sent to /dashboard from /my', async () => {
    state.kind = 'firm';
    await expect(apiOwner()).rejects.toMatchObject({ status: 404 });
    await expect(requireOwner()).rejects.toThrow('REDIRECT /dashboard');
  });
  it('a User login passes the kind check (then its one client is looked up)', async () => {
    // The fake tx has no select(): reaching the client lookup proves the kind check let it through.
    await expect(apiOwner()).rejects.toThrow(/select/);
  });
});
