/** Boot-time fail-fast: validates env before serving any request (Gate 0 item 3). */
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { loadDotEnv, parseEnv } = await import('@ledgerlens/config/env');
    loadDotEnv();
    try {
      parseEnv();
    } catch (e) {
      console.error(String((e as Error).message));
      process.exit(1);
    }
    if (process.env.SENTRY_DSN) {
      const Sentry = await import('@sentry/nextjs');
      Sentry.init({ dsn: process.env.SENTRY_DSN, tracesSampleRate: 0.1, environment: process.env.NODE_ENV });
    }
  }
}

export async function onRequestError(...args: unknown[]) {
  if (process.env.SENTRY_DSN) {
    const Sentry = await import('@sentry/nextjs');
    // @ts-expect-error passthrough of Next's onRequestError args
    Sentry.captureRequestError(...args);
  }
}
