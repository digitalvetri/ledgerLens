/**
 * A small Express-style router, so the AuditOS route files (router.get('/companies/:id', handler(...)))
 * run unchanged inside one Next.js route handler. Supports path params, router.use(prefix, middleware),
 * JSON bodies, query strings, single-file multipart uploads (req.file) and the res methods those routes
 * use: status, json, send, setHeader, end.
 */
import type { Session } from './auth';
import { ApiError } from './http';

export interface UploadedFile {
  fieldname: string;
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

/** Path parameters. The names the routes use are listed so reading one is typed `string` (Express: ParamsDictionary). */
type ParamName = 'backupId' | 'companyId' | 'fyId' | 'group' | 'groupId' | 'id' | 'kind' | 'ledgerId' | 'lineId' | 'reportId'
  | 'restoredCompanyId' | 'revisionId' | 'ruleId' | 'target' | 'taxType' | 'typeCode' | 'typeId' | 'voucherId';
export type Params = Record<string, string> & Record<ParamName, string>;

export interface Req {
  method: string;
  path: string;
  params: Params;
  query: Record<string, string | undefined>;
  body: any; // eslint-disable-line @typescript-eslint/no-explicit-any -- validated by zod in each route, as in AuditOS
  file?: UploadedFile;
  session?: Session;
  ip: string | null;
  headers: Record<string, string | undefined>;
  raw: Request;
  /** Run by the route once the request's transaction has committed (e.g. removing stored files); not run if it failed. */
  afterCommit?: (() => Promise<void>)[];
}

export interface Res {
  status(code: number): Res;
  json(body: unknown): void;
  send(body: string | Buffer | Uint8Array): void;
  setHeader(name: string, value: string): void;
  end(): void;
}

type Next = (err?: unknown) => void;
type Handler = (req: Req, res: Res, next: Next) => unknown;

interface Layer {
  method: string | null; // null = middleware (use)
  keys: string[];
  re: RegExp;
  prefix: boolean;
  handlers: Handler[];
}

function compile(path: string, prefix: boolean): { re: RegExp; keys: string[] } {
  const keys: string[] = [];
  const src = path
    .split('/')
    .map((seg) => {
      if (seg.startsWith(':')) {
        keys.push(seg.slice(1));
        return '([^/]+)';
      }
      return seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    })
    .join('/');
  return { re: new RegExp(`^${src}${prefix ? '(?:/.*)?' : '/?'}$`), keys };
}

class ResImpl implements Res {
  code = 200;
  headers = new Headers();
  body: BodyInit | null = null;
  done = false;
  status(code: number) {
    this.code = code;
    return this;
  }
  json(body: unknown) {
    this.headers.set('content-type', 'application/json');
    this.body = JSON.stringify(body);
    this.done = true;
  }
  send(body: string | Buffer | Uint8Array) {
    this.body = typeof body === 'string' ? body : new Uint8Array(body);
    this.done = true;
  }
  setHeader(name: string, value: string) {
    this.headers.set(name, value);
  }
  end() {
    this.done = true;
  }
  toResponse(): Response {
    return new Response(this.code === 204 ? null : this.body, { status: this.code, headers: this.headers });
  }
}

export class Router {
  private layers: Layer[] = [];

  private add(method: string | null, path: string, handlers: Handler[], prefix = false) {
    const { re, keys } = compile(path, prefix);
    this.layers.push({ method, keys, re, prefix, handlers });
  }
  get(path: string, ...h: Handler[]) {
    this.add('GET', path, h);
  }
  post(path: string, ...h: Handler[]) {
    this.add('POST', path, h);
  }
  put(path: string, ...h: Handler[]) {
    this.add('PUT', path, h);
  }
  patch(path: string, ...h: Handler[]) {
    this.add('PATCH', path, h);
  }
  delete(path: string, ...h: Handler[]) {
    this.add('DELETE', path, h);
  }
  use(path: string, ...h: Handler[]) {
    this.add(null, path, h, true);
  }

  /** Run the request through the matching layers; returns the Response (404 envelope when nothing matched). */
  async handle(req: Req): Promise<Response> {
    const res = new ResImpl();
    let matchedRoute = false;
    for (const layer of this.layers) {
      if (layer.method && layer.method !== req.method) continue;
      const m = layer.re.exec(req.path);
      if (!m) continue;
      if (layer.method) matchedRoute = true;
      req.params = Object.fromEntries(layer.keys.map((k, i) => [k, decodeURIComponent(m[i + 1]!)])) as Params;
      for (const h of layer.handlers) {
        const outcome = await new Promise<unknown>((resolve) => {
          try {
            const r = h(req, res, (err?: unknown) => resolve(err ?? 'next'));
            // Plain (non-handler) middleware may return a promise and never call next on success.
            if (r instanceof Promise) r.catch((e) => resolve(e));
          } catch (e) {
            resolve(e);
          }
        });
        if (outcome === 'handled') return res.toResponse();
        if (outcome !== 'next') throw outcome;
        if (res.done) return res.toResponse();
      }
      if (res.done) return res.toResponse();
    }
    if (!matchedRoute) throw ApiError.notFound('No such endpoint.');
    return res.toResponse();
  }
}

/** Multipart single-file upload (replaces multer's upload.single). Size limit in bytes. */
export function uploadSingle(field: string, maxBytes: number, accept?: (f: UploadedFile) => boolean): Handler {
  return (req, _res, next) => {
    (async () => {
      const form = await req.raw.formData();
      const f = form.get(field);
      if (f && typeof f !== 'string') {
        if (f.size > maxBytes) throw ApiError.unprocessable('too_large', `File is larger than ${Math.round(maxBytes / 1024 / 1024)} MB.`);
        const file: UploadedFile = { fieldname: field, originalname: f.name, mimetype: f.type, size: f.size, buffer: Buffer.from(await f.arrayBuffer()) };
        if (accept && !accept(file)) throw ApiError.unprocessable('unsupported_file', 'Upload an Excel (.xlsx) file.');
        req.file = file;
      }
      req.body = Object.fromEntries([...form.entries()].filter(([, v]) => typeof v === 'string'));
    })().then(() => next(), next);
  };
}
