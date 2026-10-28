import 'server-only';
import { env as loadEnv } from '@ledgerlens/config/env';

/** Validated env (fail fast on first access — instrumentation.ts touches it at boot). */
export const env = loadEnv;
