// Local `pnpm dev`: port comes from PORT in the root .env (default 3000), so two local projects can share a machine.
import { existsSync, readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { parseEnv } from 'node:util';

const envFile = new URL('../../../.env', import.meta.url);
const port = process.env.PORT ?? (existsSync(envFile) ? parseEnv(readFileSync(envFile, 'utf8')).PORT : undefined) ?? '3000';
const next = new URL('../node_modules/next/dist/bin/next', import.meta.url).pathname;
const child = spawn(process.execPath, [next, 'dev', '--port', port], { stdio: 'inherit' });
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => child.kill(s));
child.on('exit', (code) => process.exit(code ?? 0));
