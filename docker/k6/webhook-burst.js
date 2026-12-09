// Gate 9.3: 50 captures/second for 60 s against the Evolution webhook receiver.
//   docker run --rm -i --add-host=host.docker.internal:host-gateway -v $PWD:/w grafana/k6 run /w/docker/k6/webhook-burst.js
import http from 'k6/http';
import { check } from 'k6';

const t = JSON.parse(open('/w/.artifacts/k6-target.json'));
const BASE = __ENV.TARGET ?? 'http://host.docker.internal:3002';

export const options = {
  scenarios: { burst: { executor: 'constant-arrival-rate', rate: 50, timeUnit: '1s', duration: '60s', preAllocatedVUs: 60, maxVUs: 200 } },
  thresholds: { http_req_duration: ['p(95)<300'], checks: ['rate==1.0'] },
};

export default function () {
  const id = `K6${__VU}x${__ITER}x${Date.now()}`;
  const jid = t.groups[(__VU * 7919 + __ITER) % t.groups.length];
  const body = JSON.stringify({
    event: 'messages.upsert',
    instance: 'k6',
    data: {
      key: { remoteJid: jid, fromMe: false, id, participant: '919876543210@s.whatsapp.net' },
      pushName: 'Load',
      message: { imageMessage: { mimetype: 'image/jpeg', fileLength: '84512' } },
      messageTimestamp: Math.floor(Date.now() / 1000),
    },
  });
  const r = http.post(`${BASE}/api/webhooks/evolution/${t.connectionId}`, body, { headers: { 'content-type': 'application/json', 'x-ll-secret': t.secret } });
  check(r, { 'status 200': (x) => x.status === 200, 'capture created': (x) => x.json('captureId') !== undefined });
}
