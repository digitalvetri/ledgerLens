/**
 * Test harness for Tools: a real LedgerLens firm (testkit makeFirm) and members per role. `api()` sends a request
 * through the same code path the /api/tools route uses (lib/dispatch.ts: firm-scoped RLS transaction, error
 * envelope, tool runs started after commit); only the cookie sign-in is skipped.
 */
import { memberships, withFirm } from '@ledgerlens/db';
import { makeFirm, makeUser } from '@ledgerlens/db/testkit';
import type { Role } from '../../../shared/server/rbac';
import type { Session } from '../lib/auth';
import { dispatch } from '../lib/dispatch';

export interface Member { userId: string; role: Role; session: Session }
export interface ApiResult { status: number; body: any; bytes: Buffer; headers: Headers } // eslint-disable-line @typescript-eslint/no-explicit-any -- test assertions read any shape

export interface Firm {
  firmId: string;
  owner: Member;
  member(role: Role, opts?: { impersonating?: boolean }): Promise<Member>;
  api(path: string, opts?: { method?: string; body?: unknown; files?: { name: string; bytes: Buffer; type?: string }[]; as?: Member }): Promise<ApiResult>;
}

export async function startFirm(): Promise<Firm> {
  const { firmId, ownerId } = await makeFirm();
  const session = (userId: string, role: Role, impersonating = false): Session => ({ userId, firmId, role, impersonating });
  const owner: Member = { userId: ownerId, role: 'owner', session: session(ownerId, 'owner') };

  async function member(role: Role, opts: { impersonating?: boolean } = {}): Promise<Member> {
    const u = await makeUser(`Tools ${role}`);
    await withFirm(firmId, (tx) => tx.insert(memberships).values({ firmId, userId: u.id, role, status: 'active' }), { userId: ownerId });
    return { userId: u.id, role, session: session(u.id, role, opts.impersonating) };
  }

  async function api(path: string, opts: { method?: string; body?: unknown; files?: { name: string; bytes: Buffer; type?: string }[]; as?: Member } = {}): Promise<ApiResult> {
    const who = opts.as ?? owner;
    let init: RequestInit = { method: opts.method ?? 'GET' };
    if (opts.files) {
      const form = new FormData();
      for (const f of opts.files) form.append('files', new Blob([new Uint8Array(f.bytes)], { type: f.type ?? 'application/octet-stream' }), f.name);
      init = { method: 'POST', body: form };
    } else if (opts.body !== undefined) {
      init = { method: opts.method ?? 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(opts.body) };
    }
    const res = await dispatch(new Request(`http://test.local${path}`, init), who.session, '127.0.0.1');
    const bytes = Buffer.from(await res.arrayBuffer());
    let body: unknown = null;
    if ((res.headers.get('content-type') ?? '').includes('application/json')) body = JSON.parse(bytes.toString('utf8'));
    return { status: res.status, body, bytes, headers: res.headers };
  }

  return { firmId, owner, member, api };
}

/** Polls a tool job until it is completed or failed (the runner works after the request returns). */
export async function waitForJob(f: Firm, jobId: string, as?: Member, timeoutMs = 90_000): Promise<ApiResult> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const r = await f.api(`/api/tool-jobs/${jobId}`, { as });
    if (r.status !== 200) return r;
    if (r.body.data.status === 'completed' || r.body.data.status === 'failed') return r;
    if (Date.now() > until) throw new Error(`job ${jobId} still ${r.body.data.status} after ${timeoutMs} ms`);
    await new Promise((res) => setTimeout(res, 150));
  }
}

/** Upload one or more files for a tool and run it; returns the finished job (with its output document). */
export async function runTool(f: Firm, toolId: string, files: { name: string; bytes: Buffer; type?: string }[], options: Record<string, unknown> = {}, as?: Member) {
  const ids: string[] = [];
  for (const file of files) {
    const up = await f.api(`/api/tools/uploads?tool_id=${toolId}`, { files: [file], as });
    if (up.status !== 201) throw new Error(`upload ${file.name} → ${up.status} ${JSON.stringify(up.body)}`);
    ids.push(up.body.data.items[0].id);
  }
  const job = await f.api(`/api/tools/${toolId}/jobs`, { body: { input_document_ids: ids, options }, as });
  if (job.status !== 202) throw new Error(`job → ${job.status} ${JSON.stringify(job.body)}`);
  return { inputIds: ids, job: await waitForJob(f, job.body.data.id, as) };
}
