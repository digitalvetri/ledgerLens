'use client';

export class ApiError extends Error {
  constructor(public status: number, message: string, public body: Record<string, unknown>) {
    super(message);
  }
}

/** JSON fetch helper for client components; throws ApiError with the server's message. */
export async function api<T = unknown>(url: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, ...rest } = init;
  const res = await fetch(url, {
    ...rest,
    method: rest.method ?? (json !== undefined ? 'POST' : 'GET'),
    headers: { ...(json !== undefined ? { 'content-type': 'application/json' } : {}), ...rest.headers },
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const issues = (body.issues as { message: string }[] | undefined)?.map((i) => i.message).join(', ');
    throw new ApiError(res.status, String(issues || body.error || body.message || res.statusText), body);
  }
  // Something was saved: the Review number and the bell are counted again (app-shell).
  if ((init.method ?? (json !== undefined ? 'POST' : 'GET')) !== 'GET') window.dispatchEvent(new Event('ll:changed'));
  return body as T;
}
