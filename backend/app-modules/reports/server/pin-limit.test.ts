import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { hashShareToken, redis } from '@ledgerlens/server';
import { takePinTry } from './pin-limit';

const ip = (n: number) => `10.0.${Math.floor(n / 250)}.${n % 250}`;

test('one address gets 5 tries, and cannot lock the link for others', async () => {
  const t = randomUUID();
  for (let i = 0; i < 5; i++) expect(await takePinTry(t, 'a')).not.toBeNull();
  for (let i = 0; i < 40; i++) expect(await takePinTry(t, 'a')).toBeNull();
  expect(await takePinTry(t, 'b')).not.toBeNull();
});

test('many addresses share 20 wrong tries on a link; another link is not affected', async () => {
  const t = randomUUID();
  for (let i = 0; i < 20; i++) expect(await takePinTry(t, ip(i))).not.toBeNull();
  expect(await takePinTry(t, ip(21))).toBeNull();
  expect(await takePinTry(randomUUID(), ip(21))).not.toBeNull();
});

test('a link gets 100 wrong tries a day', async () => {
  const t = randomUUID();
  const all = `ll:rl:share-pin:${hashShareToken(t).slice(0, 16)}:all`;
  for (let i = 0; i < 100; i++) {
    if (i % 20 === 0) await redis().del(all); // the next 15 minutes
    expect(await takePinTry(t, ip(i))).not.toBeNull();
  }
  await redis().del(all);
  expect(await takePinTry(t, ip(101))).toBeNull();
});

test('correct PINs do not use up the link', async () => {
  const t = randomUUID();
  for (let i = 0; i < 150; i++) {
    const tr = await takePinTry(t, ip(i));
    expect(tr).not.toBeNull();
    await tr!.correct();
  }
});
