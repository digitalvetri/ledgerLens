import { describe, expect, it } from 'vitest';
import { parseEnv } from './env';

const base = {
  APP_URL: 'http://localhost:3000', NODE_ENV: 'test', DATABASE_URL: 'postgres://a', DATABASE_ADMIN_URL: 'postgres://b',
  REDIS_URL: 'redis://localhost', ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
  BETTER_AUTH_SECRET: 'x'.repeat(32), EVOLUTION_BASE_URL: 'http://localhost:8080', EVOLUTION_GLOBAL_API_KEY: 'abcdefgh',
  EXTRACTOR: 'mock', S3_ENDPOINT: 'http://localhost:9000', S3_REGION: 'ap-south-1', S3_BUCKET: 'b', S3_ACCESS_KEY: 'k',
  S3_SECRET_KEY: 's', EMAIL_PROVIDER: 'log',
  EMAIL_FROM: 'a@b.c',
};

describe('env', () => {
  it('parses a valid env', () => {
    expect(parseEnv(base).SUPERADMIN_EMAILS).toEqual([]);
  });
  it('fails fast listing the missing var', () => {
    const { DATABASE_URL: _d, ...rest } = base;
    expect(() => parseEnv(rest)).toThrow(/DATABASE_URL/);
  });
  it('needs no platform AI key — firms bring their own', () => {
    expect(parseEnv({ ...base, EXTRACTOR: 'anthropic' }).EXTRACTOR).toBe('anthropic');
  });
  it('rejects mock providers in production', () => {
    expect(() => parseEnv({ ...base, NODE_ENV: 'production', APP_ENV: 'production' })).toThrow(/not allowed in production/);
    expect(() => parseEnv({ ...base, NODE_ENV: 'production' })).not.toThrow();
  });
  it('rejects a short encryption key', () => {
    expect(() => parseEnv({ ...base, ENCRYPTION_KEY: 'abc' })).toThrow(/32 bytes/);
  });
});
