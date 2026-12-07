import Docker from 'dockerode';
import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { createHash } from 'node:crypto';
import { Redis } from 'ioredis';

export const API = process.env.API_URL ?? 'http://api:3000';
export const MAILPIT = process.env.MAILPIT_URL ?? 'http://mailpit:8025';
export const docker = new Docker({ socketPath: '/var/run/docker.sock' });

export const uniq = (p: string) => `${p}-${randomBytes(3).toString('hex')}`;

/**
 * Per-step budgets for tests that span container lifecycle operations (#79). A test's own timeout must be
 * the sum of the steps it waits for, so a slow step fails with its own message, not the runner's generic
 * timeout. Cold provisioning has been measured at about 31 s on a slower cloud host.
 */
export const LIFECYCLE = { provisionMs: 90_000, applyMs: 60_000, teardownMs: 60_000, slackMs: 30_000 } as const;
export const lifecycleBudget = (o: { provisions?: number; applies?: number; teardowns?: number }) =>
  (o.provisions ?? 0) * LIFECYCLE.provisionMs + (o.applies ?? 0) * LIFECYCLE.applyMs + (o.teardowns ?? 0) * LIFECYCLE.teardownMs + LIFECYCLE.slackMs;

/** Thrown from a waitFor condition to stop waiting at once (a definite failure, not "not yet"). */
export class WaitAbort extends Error {}

export async function waitFor<T>(fn: () => Promise<T | null | undefined | false>, timeoutMs = 60_000, every = 500, what = 'condition'): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  while (Date.now() < deadline) {
    try {
      const v = await fn();
      if (v) return v as T;
    } catch (e) {
      if (e instanceof WaitAbort) throw new Error(`while waiting for ${what}: ${e.message}`);
      last = e;
    }
    await sleep(every);
  }
  throw new Error(`timed out waiting for ${what}${last ? `: ${(last as Error).message}` : ''}`);
}

export async function requestCode(email: string): Promise<Response> {
  return fetch(`${API}/api/auth/request-code`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email }) });
}

/** Reads the most recent sign-in code sent to `email` from Mailpit. */
export async function readCode(email: string, notBefore = 0): Promise<string> {
  return waitFor(async () => {
    const res = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`);
    const body: any = await res.json();
    const msg = (body.messages ?? []).find((m: any) => new Date(m.Created).getTime() >= notBefore - 1000);
    const code = msg?.Snippet?.match(/\b(\d{6})\b/)?.[1];
    return code ?? null;
  }, 20_000, 300, `email to ${email}`);
}

/** Test-only: reset the per-email code limiter so fixed test accounts survive repeated runs. */
async function resetEmailLimit(email: string): Promise<void> {
  const r = new Redis(process.env.REDIS_URL ?? 'redis://redis:6379');
  await r.del(`rl:code:email:${createHash('sha256').update(email).digest('hex')}`);
  r.disconnect();
}

export async function login(email: string): Promise<string> {
  await resetEmailLimit(email);
  const t = Date.now();
  const r = await requestCode(email);
  if (r.status !== 202) throw new Error(`request-code failed: ${r.status} ${await r.text()}`);
  const code = await readCode(email, t);
  const v = await fetch(`${API}/api/auth/verify`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, code }) });
  if (v.status !== 200) throw new Error(`verify failed: ${v.status} ${await v.text()}`);
  const cookie = v.headers.get('set-cookie')!.split(';')[0];
  return cookie;
}

export interface Client {
  get(path: string): Promise<{ status: number; body: any }>;
  post(path: string, body?: unknown, headers?: Record<string, string>): Promise<{ status: number; body: any }>;
  put(path: string, body: unknown): Promise<{ status: number; body: any }>;
  del(path: string): Promise<{ status: number; body: any }>;
  patch(path: string, body: unknown): Promise<{ status: number; body: any }>;
  raw(path: string): Promise<Response>;
}

export function client(cookie: string): Client {
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const isText = typeof body === 'string';
    const res = await fetch(`${API}${path}`, {
      method,
      headers: { cookie, ...(body !== undefined ? { 'content-type': isText ? 'text/csv' : 'application/json' } : {}), ...headers },
      body: body === undefined ? undefined : isText ? body : JSON.stringify(body),
    });
    const text = await res.text();
    let parsed: any = text;
    try { parsed = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, body: parsed };
  };
  return {
    get: (p) => call('GET', p),
    post: (p, b, h) => call('POST', p, b ?? {}, h),
    put: (p, b) => call('PUT', p, b),
    del: (p) => call('DELETE', p),
    patch: (p, b) => call('PATCH', p, b),
    raw: (p) => fetch(`${API}${p}`, { headers: { cookie } }),
  };
}

export async function ingest(slug: string, token: string, body: unknown): Promise<{ status: number; body: any }> {
  const res = await fetch(`${API}/api/v1/ingest/${slug}/telemetry`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

export async function waitForState(c: Client, id: string, states: string[], timeoutMs = 150_000): Promise<any> {
  return waitFor(async () => {
    const r = await c.get(`/api/events/${id}`);
    if (r.body.event?.state === 'failed' && !states.includes('failed')) throw new WaitAbort(`event failed: ${r.body.event.lastError}`);
    return states.includes(r.body.event?.state) ? r.body.event : null;
  }, timeoutMs, 500, `event ${id} to reach ${states.join('/')}`);
}

/** Destroys every non-destroyed event visible to this client and waits until gone. */
export async function destroyAll(c: Client, timeoutMs?: number): Promise<void> {
  const { body } = await c.get('/api/events');
  for (const e of body.events ?? []) {
    if (['destroyed', 'destroying'].includes(e.state)) continue;
    await c.post(`/api/events/${e.id}/destroy`, { confirmSlug: e.slug });
  }
  for (const e of body.events ?? []) if (e.state !== 'destroyed') await waitForState(c, e.id, ['destroyed'], timeoutMs);
}

export async function dockerExists(kind: 'container' | 'network' | 'volume', name: string): Promise<boolean> {
  try {
    if (kind === 'container') await docker.getContainer(name).inspect();
    else if (kind === 'network') await docker.getNetwork(name).inspect();
    else await docker.getVolume(name).inspect();
    return true;
  } catch (e) {
    if ((e as any).statusCode === 404) return false;
    throw e;
  }
}

export const resourceNamesFor = async (eventId: string) => {
  const list = await docker.listContainers({ all: true, filters: { label: [`io.conspectus.event=${eventId}`] } });
  const db = list.find((c) => c.Labels['io.conspectus.component'] === 'db')!.Names[0].slice(1);
  const prefix = db.replace(/-db$/, '');
  return { prefix, db, worker: `${prefix}-worker`, network: `${prefix}-net`, volume: `${prefix}-data` };
};

export async function containerMemMiB(name: string): Promise<number> {
  const s: any = await docker.getContainer(name).stats({ stream: false });
  const cache = s.memory_stats?.stats?.inactive_file ?? 0;
  return Math.round(((s.memory_stats?.usage ?? 0) - cache) / 1024 / 1024 * 10) / 10;
}

/** Runs a command inside a container, returns combined output and exit code. */
export async function dockerExec(name: string, cmd: string[]): Promise<{ output: string; exitCode: number }> {
  const exec = await docker.getContainer(name).exec({ Cmd: cmd, AttachStdout: true, AttachStderr: true });
  const stream = await exec.start({ hijack: true, stdin: false });
  const chunks: Buffer[] = [];
  await new Promise<void>((resolve) => { stream.on('data', (c: Buffer) => chunks.push(c)); stream.on('end', () => resolve()); });
  const info = await exec.inspect();
  return { output: Buffer.concat(chunks).toString('utf8'), exitCode: info.ExitCode ?? -1 };
}

/** Runs one SQL statement in an event's own database (psql in its db container); returns the rows as text. */
export async function eventPsql(eventId: string, statement: string): Promise<string> {
  const { db } = await resourceNamesFor(eventId);
  const exec = await docker.getContainer(db).exec({ Cmd: ['psql', '-h', '127.0.0.1', '-U', 'event', '-d', 'event', '-tAqc', statement], AttachStdout: true, AttachStderr: true });
  const stream = await exec.start({ hijack: true, stdin: false });
  const chunks: Buffer[] = [];
  await new Promise<void>((resolve) => { stream.on('data', (c: Buffer) => chunks.push(c)); stream.on('end', () => resolve()); });
  // Demultiplex Docker's stream frames: [type, 0, 0, 0, size (4 bytes, big-endian)] + payload.
  const raw = Buffer.concat(chunks);
  let out = '';
  for (let o = 0; o + 8 <= raw.length;) { const n = raw.readUInt32BE(o + 4); out += raw.subarray(o + 8, o + 8 + n).toString('utf8'); o += 8 + n; }
  out = out.trim();
  if ((await exec.inspect()).ExitCode !== 0) throw new Error(`psql failed: ${out}`);
  return out;
}

const ADMIN_EMAIL = (process.env.PLATFORM_ADMIN_EMAILS ?? 'platform-admin@example.test').split(',')[0].trim();
/**
 * Raises an account's overlapping-event quota through the operator API (SPEC §21). For tests that
 * need two live events under one account (cross-event isolation); the default is 1.
 */
export async function grantEventQuota(email: string, eventQuota: number | null = 3): Promise<void> {
  const admin = client(await login(ADMIN_EMAIL));
  const users = (await admin.get(`/api/admin/users?q=${encodeURIComponent(email)}`)).body.users;
  const u = users.find((x: any) => x.email === email);
  if (!u) throw new Error(`no user ${email}`);
  const r = await admin.put(`/api/admin/users/${u.id}/quota`, { eventQuota });
  if (r.status !== 200) throw new Error(`quota change failed: ${r.status}`);
}

/**
 * Moves an event to the operator-only `internal` tier (no minimum reporting interval, ADR 0034), for tests whose
 * data is denser than the free tier's one reading per device every 10 s.
 */
export async function useInternalTier(eventId: string): Promise<void> {
  const admin = client(await login(ADMIN_EMAIL));
  const r = await admin.put(`/api/admin/events/${eventId}/tier`, { tier: 'internal' });
  if (r.status !== 200) throw new Error(`tier change failed: ${r.status} ${JSON.stringify(r.body)}`);
}
