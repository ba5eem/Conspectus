export class ApiError extends Error {
  status: number;
  body: any;
  constructor(status: number, body: any) {
    super(body?.message ?? body?.error ?? `HTTP ${status}`);
    this.status = status;
    this.body = body;
  }
}

async function call<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const isText = typeof body === 'string';
  const sendBody = method === 'GET' ? undefined : body === undefined ? {} : body;
  const res = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: sendBody === undefined ? {} : { 'content-type': isText ? 'text/csv' : 'application/json' },
    body: sendBody === undefined ? undefined : isText ? (sendBody as string) : JSON.stringify(sendBody),
  });
  const text = await res.text();
  let data: any = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = { message: text }; }
  if (!res.ok) throw new ApiError(res.status, data);
  return data as T;
}

export const api = {
  get: <T = any>(p: string) => call<T>('GET', p),
  post: <T = any>(p: string, b?: unknown) => call<T>('POST', p, b),
  put: <T = any>(p: string, b: unknown) => call<T>('PUT', p, b),
  del: <T = any>(p: string) => call<T>('DELETE', p),
  patch: <T = any>(p: string, b: unknown) => call<T>('PATCH', p, b),
};

export function errorText(e: unknown): string {
  if (e instanceof ApiError) {
    const issues = e.body?.issues?.map((i: any) => `${i.path}: ${i.message}`).join('; ');
    return issues ? `${e.message} (${issues})` : e.message;
  }
  return (e as Error).message;
}

export function navigate(to: string): void {
  history.pushState(null, '', to);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

export const fmt = (d: string | null | undefined, tz?: string) =>
  d ? new Date(d).toLocaleString(undefined, { timeZone: tz, dateStyle: 'medium', timeStyle: 'short' }) : '—';

export function relative(d: string | null | undefined): string {
  if (!d) return '—';
  const s = Math.round((new Date(d).getTime() - Date.now()) / 1000);
  const a = Math.abs(s);
  const v = a < 60 ? `${a}s` : a < 3600 ? `${Math.round(a / 60)}m` : a < 86400 ? `${Math.round(a / 3600)}h` : `${Math.round(a / 86400)}d`;
  return s >= 0 ? `in ${v}` : `${v} ago`;
}
