import { firmChannel, newRedis } from '@ledgerlens/server';
import { apiFirm, route } from '../../../context';

export const dynamic = 'force-dynamic';

/** Server-Sent Events: fans out the firm's Redis channel (§4, QR refresh, live captures, export progress). */
export const GET = route(async (req: Request) => {
  const c = await apiFirm('read');
  const sub = newRedis();
  const enc = new TextEncoder();
  let ping: ReturnType<typeof setInterval>;
  const stream = new ReadableStream({
    async start(ctrl) {
      const send = (s: string) => {
        try {
          ctrl.enqueue(enc.encode(s));
        } catch {
          // stream already closed by the client
        }
      };
      send(': connected\n\n');
      await sub.subscribe(firmChannel(c.firmId));
      sub.on('message', (_ch, msg) => send(`data: ${msg}\n\n`));
      ping = setInterval(() => send(': ping\n\n'), 25000);
      req.signal.addEventListener('abort', () => {
        clearInterval(ping);
        void sub.quit();
        try {
          ctrl.close();
        } catch {
          // stream already closed by the client
        }
      });
    },
    cancel() {
      clearInterval(ping);
      void sub.quit();
    },
  });
  return new Response(stream, {
    headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' },
  });
});
