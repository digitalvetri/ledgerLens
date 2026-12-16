import { expect, test } from 'vitest';
import { safeNext } from './safe-next';

test('pages of this app are kept', () => {
  for (const p of ['/dashboard', '/onboarding', '/clients/1?tab=bank&x=%2Fa#top', '/invite/abc?to=https://x.com']) expect(safeNext(p)).toBe(p);
});

test('addresses a browser would open on another site go to the dashboard', () => {
  for (const p of [null, undefined, '', 'https://evil.com', '//evil.com', '/\\evil.com', '/\\/evil.com', '/\t/evil.com', '/\n/evil.com', '/\r\\evil.com', '/.//evil.com', '/x/..//evil.com', 'javascript:alert(1)', ' //evil.com', '//'])
    expect(safeNext(p), JSON.stringify(p)).toBe('/dashboard');
});
