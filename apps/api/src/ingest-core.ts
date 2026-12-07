import type { Sql } from 'postgres';
import { sha256 } from '#shared/crypto.ts';
import { validateMessage } from '#shared/telemetry.ts';
import { LIVE_STATES } from '#shared/lifecycle.ts';
import { minIntervalFor, refuseDenseInBatch, spacingToleranceSeconds, tierOf } from '#shared/tiers.ts';
import { HttpError, type Ctx } from './context.ts';
import { ipAllowed } from './ipallow.ts';

/**
 * Protocol-independent ingestion pipeline shared by REST and MQTT (ADR 0003, ADR 0008).
 * When ingestMessages() resolves, every "accepted" message is committed to the event DB.
 */
export const MAX_BATCH = 500;
const REJECTED_KEEP = 1000;

export type MessageStatus = 'accepted' | 'duplicate' | 'rejected';
export interface MessageResult { message_id: string | null; status: MessageStatus; errors?: string[]; code?: string }
export interface IngestSummary { accepted: number; duplicates: number; rejected: number; results: MessageResult[] }
export interface DeviceIdentity { id: string; device_key: string; token_hash: string }

/**
 * Finds the live event for a slug or throws 404 (unknown) / 409 (not accepting data). With a client
 * IP, also enforces the event's ingestion allowlist (403, ADR 0018).
 */
export async function resolveLiveEvent(ctx: Ctx, slug: string, clientIp?: string | null): Promise<any> {
  const [ev] = await ctx.sql`SELECT * FROM events WHERE slug = ${slug} AND state <> 'destroyed' ORDER BY created_at DESC LIMIT 1`;
  if (!ev) throw new HttpError(404, 'event_not_found');
  if (!LIVE_STATES.includes(ev.state)) throw new HttpError(409, 'event_not_accepting', `event is ${ev.state}`);
  if (clientIp !== undefined && !ipAllowed(clientIp, ev.ingest_cidrs)) throw new HttpError(403, 'ip_not_allowed', 'this event only accepts data from approved networks');
  return ev;
}

export async function authenticateDevice(db: Sql, token: string): Promise<DeviceIdentity | null> {
  if (!token) return null;
  const h = sha256(token);
  const [device] = await db`SELECT id, device_key, token_hash FROM devices WHERE token_hash = ${h} AND revoked_at IS NULL`;
  return (device as unknown as DeviceIdentity) ?? null;
}

/** True while the device still exists, is not revoked and still uses this token. */
export async function deviceStillValid(db: Sql, device: DeviceIdentity): Promise<boolean> {
  const rows = await db`SELECT 1 FROM devices WHERE id = ${device.id} AND token_hash = ${device.token_hash} AND revoked_at IS NULL`;
  return rows.length > 0;
}

/** Accepts a single object, an array, or {"messages": [...]}. */
export function unpackMessages(body: unknown): unknown[] {
  if (Array.isArray(body)) return body;
  if (body && typeof body === 'object' && Array.isArray((body as any).messages)) return (body as any).messages;
  if (body && typeof body === 'object') return [body];
  return [];
}

/** Deepest JSON nesting a message may have (S28). Deeper payloads are refused and stored without their body. */
export const MAX_PAYLOAD_DEPTH = 32;

/** True when `v` nests arrays/objects more than `max` levels deep. Iterative, so hostile input can't overflow the stack. */
export function nestedDeeperThan(v: unknown, max: number): boolean {
  const stack: [unknown, number][] = [[v, 0]];
  while (stack.length) {
    const [x, d] = stack.pop()!;
    if (x === null || typeof x !== 'object') continue;
    if (d >= max) return true;
    for (const child of Array.isArray(x) ? x : Object.values(x)) if (child !== null && typeof child === 'object') stack.push([child, d + 1]);
  }
  return false;
}

export async function storeRejected(db: Sql, deviceId: string | null, rows: { errors: string[]; payload: unknown }[]): Promise<void> {
  if (!rows.length) return;
  // Envelope errors from every protocol land here with the raw body: never store a hostile nesting depth.
  rows = rows.map((r) => (nestedDeeperThan(r.payload, MAX_PAYLOAD_DEPTH) ? { errors: r.errors, payload: { omitted: `payload is nested more than ${MAX_PAYLOAD_DEPTH} levels deep` } } : r));
  await db`INSERT INTO telemetry_rejected (device_id, errors, payload)
    SELECT ${deviceId}::uuid, errors, payload FROM jsonb_to_recordset(${db.json(rows as any)}) AS x(errors jsonb, payload jsonb)`;
  await db`DELETE FROM telemetry_rejected WHERE id <= (SELECT max(id) - ${REJECTED_KEEP} FROM telemetry_rejected)`;
}

/** Optional observer for ingestion counts (set by the app for the admin dashboard, ADR 0019). */
export type IngestProtocol = 'rest' | 'ws' | 'mqtt' | 'lorawan' | 'demo' | 'sim' | 'phone';
export interface IngestCounts { accepted: number; rejected: number; duplicates: number; protocol: IngestProtocol }
let onIngest: ((c: IngestCounts) => void) | null = null;
/** Counts only (admin dashboard, ADR 0019; Prometheus, ADR 0025): never payloads or device identities. */
export function setIngestObserver(fn: (c: IngestCounts) => void): void { onIngest = fn; }

/**
 * Basic ingestion protection (S20): throws HttpError 429 (with retryAfterSeconds) before anything is
 * stored when a device or event exceeds its message allowance. Set by the app; not applied to the demo.
 */
export type IngestLimiter = (ev: any, db: Sql, device: DeviceIdentity, count: number) => Promise<void>;
let limiter: IngestLimiter | null = null;
export function setIngestLimiter(fn: IngestLimiter | null): void { limiter = fn; }

/** Fixed 10 s windows in Redis; a refused batch is refunded so it doesn't count against a retry. */
export function redisIngestLimiter(redis: Ctx['redis'], limits: { perDevicePer10s: number; perEventPer10s: number }): IngestLimiter {
  return async (ev, _db, device, count) => {
    const win = Math.floor(Date.now() / 10_000);
    const devKey = `rl:ing:d:${ev.id}:${device.id}:${win}`;
    const evKey = `rl:ing:e:${ev.id}:${win}`;
    const res = await redis.multi().incrby(devKey, count).expire(devKey, 20).incrby(evKey, count).expire(evKey, 20).exec();
    const dev = Number(res?.[0]?.[1] ?? 0);
    const evn = Number(res?.[2]?.[1] ?? 0);
    const over = dev > limits.perDevicePer10s ? 'device' : evn > limits.perEventPer10s ? 'event' : null;
    if (!over) return;
    await redis.multi().decrby(devKey, count).decrby(evKey, count).exec();
    const retryAfterSeconds = Math.max(1, Math.ceil((10_000 - (Date.now() % 10_000)) / 1000));
    const max = over === 'device' ? limits.perDevicePer10s : limits.perEventPer10s;
    throw new HttpError(429, 'rate_limited',
      `${over === 'device' ? 'this device' : 'this event'} may send at most ${max} messages per 10 seconds; nothing in this request was stored, retry after ${retryAfterSeconds} s`,
      { scope: over, limitPer10s: max, retryAfterSeconds });
  };
}

/**
 * Accepted-reading count per event, kept in memory (S27 follow-up): /state and every live snapshot need it, and
 * an exact count(*) over a full free-tier event (2.6 M rows) costs ~150 ms of the event database's single CPU.
 * Every insert goes through this module, so the count is incremented after each commit and re-read from the
 * database at most every 30 s (single API process; ADR 0034). Deletions call forgetAccepted().
 */
const acceptedCache = new Map<string, { n: number; at: number }>();
const ACCEPTED_TTL_MS = 30_000;
function noteAccepted(eventId: string, n: number): void {
  const c = acceptedCache.get(eventId);
  if (c && n) c.n += n;
}
export function forgetAccepted(eventId: string): void { acceptedCache.delete(eventId); }
export const acceptedCacheSize = () => acceptedCache.size;
export async function acceptedCount(eventId: string, db: Sql): Promise<number> {
  const c = acceptedCache.get(eventId);
  if (c && Date.now() - c.at < ACCEPTED_TTL_MS) return c.n;
  const [{ n }] = await db`SELECT count(*)::int AS n FROM telemetry_raw`;
  acceptedCache.set(eventId, { n, at: Date.now() });
  return n;
}

/** Public page explaining the limits (ADR 0042), linked from limit refusals. */
let limitsUrl = '/free';
export function setLimitsUrl(url: string): void { limitsUrl = url; }
export const getLimitsUrl = () => limitsUrl;

/**
 * Tier minimum reporting interval (S27 follow-up, ADR 0034), by MEASUREMENT time: a reading is refused when
 * the same device already has a reading (stored, or earlier in this batch) less than 90% of the interval away.
 * Arrival rate doesn't matter, so buffered and batch uploads of properly spaced readings always pass.
 * Mutates the arrays: refused readings move from `toInsert` to rejected results.
 */
async function refuseTooFrequent(ev: any, db: Sql, device: DeviceIdentity, toInsert: { idx: number; row: Record<string, unknown> }[],
  results: MessageResult[], rejectedRows: { errors: string[]; payload: unknown }[]): Promise<void> {
  const min = minIntervalFor(ev.tier);
  if (min <= 0 || !toInsert.length) return;
  const tolMs = spacingToleranceSeconds(min) * 1000;
  const items = toInsert.map((t) => ({ idx: t.idx, t: Date.parse(t.row.measured_at as string), id: t.row.message_id as string }));
  const refused = refuseDenseInBatch(items, tolMs);
  const rest = items.filter((x) => !refused.has(x.idx));
  if (rest.length) {
    // One range read on (device_id, measured_at) over the batch's time span, compared here. (A per-reading EXISTS
    // let the planner fetch every reading of the device: 5 s per request on a full free-tier event.)
    const lo = Math.min(...rest.map((x) => x.t)) - tolMs;
    const hi = Math.max(...rest.map((x) => x.t)) + tolMs;
    const stored = await db`
      SELECT measured_at, message_id FROM telemetry_raw
      WHERE device_id = ${device.id} AND measured_at > ${new Date(lo)} AND measured_at < ${new Date(hi)}`;
    const times = stored.map((r: any) => ({ t: new Date(r.measured_at).getTime(), id: r.message_id as string })).sort((a, b) => a.t - b.t);
    for (const x of rest) {
      // binary search for the first stored reading later than x.t - tol
      let a = 0, b = times.length;
      while (a < b) { const m = (a + b) >> 1; if (times[m].t <= x.t - tolMs) a = m + 1; else b = m; }
      for (let k = a; k < times.length && times[k].t < x.t + tolMs; k++) {
        if (times[k].id !== x.id) { refused.add(x.idx); break; }
      }
    }
  }
  if (!refused.size) return;
  const tier = tierOf(ev.tier);
  const msg = `reading is less than ${min} s after another reading from this device; Conspectus allows one reading per device every ${min} s (by measurement time). Why: ${limitsUrl}`;
  for (let k = toInsert.length - 1; k >= 0; k--) {
    const t = toInsert[k];
    if (!refused.has(t.idx)) continue;
    toInsert.splice(k, 1);
    results[t.idx] = { message_id: t.row.message_id as string, status: 'rejected', errors: [msg], code: 'reporting_interval' };
    rejectedRows.push({ errors: [msg], payload: t.row.payload });
  }
}

export async function ingestMessages(ev: any, db: Sql, device: DeviceIdentity, messages: unknown[], protocol: IngestProtocol = 'rest', opts: { positionOnly?: boolean } = {}): Promise<IngestSummary> {
  if (limiter && protocol !== 'demo' && messages.length > 0) await limiter(ev, db, device, messages.length);
  const [schemaRow] = await db`SELECT version, definition FROM schema_versions ORDER BY version DESC LIMIT 1`;
  const now = new Date();
  const results: MessageResult[] = [];
  const toInsert: { idx: number; row: Record<string, unknown> }[] = [];
  const rejectedRows: { errors: string[]; payload: unknown }[] = [];

  messages.forEach((msg, idx) => {
    if (nestedDeeperThan(msg, MAX_PAYLOAD_DEPTH)) {
      const errors = [`payload is nested more than ${MAX_PAYLOAD_DEPTH} levels deep`];
      const id = msg && typeof msg === 'object' && typeof (msg as any).message_id === 'string' ? (msg as any).message_id.slice(0, 200) : null;
      results.push({ message_id: id, status: 'rejected', errors });
      rejectedRows.push({ errors, payload: { omitted: errors[0] } });
      return;
    }
    const v = validateMessage(schemaRow?.definition ?? null, msg, now, opts);
    const errors = [...v.errors];
    if (v.deviceKey !== undefined && v.deviceKey !== device.device_key) errors.push('device_id does not match the authenticated device');
    if (v.measuredAt) {
      if (v.measuredAt < ev.provision_at) errors.push('timestamp is before the event window (preflight start)');
      else if (v.measuredAt > ev.ends_at) errors.push('timestamp is after the event end');
    }
    if (errors.length) {
      results.push({ message_id: v.messageId ?? null, status: 'rejected', errors });
      rejectedRows.push({ errors, payload: msg });
      return;
    }
    results.push({ message_id: v.messageId!, status: 'accepted' });
    toInsert.push({
      idx,
      row: {
        device_id: device.id, message_id: v.messageId, measured_at: v.measuredAt!.toISOString(),
        schema_version: schemaRow?.version ?? null, is_test: v.measuredAt! < ev.starts_at, payload: msg,
        // As received (key order and every field kept); jsonb alone normalizes (ADR 0015).
        payload_text: JSON.stringify(msg),
      },
    });
  });

  await refuseTooFrequent(ev, db, device, toInsert, results, rejectedRows);

  await db.begin(async (tx) => {
    if (toInsert.length) {
      const inserted = await tx`
        INSERT INTO telemetry_raw (device_id, message_id, measured_at, schema_version, is_test, payload, payload_text)
        SELECT device_id, message_id, measured_at, schema_version, is_test, payload, payload_text
        FROM jsonb_to_recordset(${tx.json(toInsert.map((t) => t.row) as any)})
          AS x(device_id uuid, message_id text, measured_at timestamptz, schema_version int, is_test boolean, payload jsonb, payload_text text)
        ON CONFLICT (device_id, message_id) DO NOTHING
        RETURNING message_id`;
      const fresh = new Set(inserted.map((r: any) => r.message_id));
      for (const t of toInsert) {
        const id = t.row.message_id as string;
        if (fresh.has(id)) fresh.delete(id); // first occurrence wins
        else results[t.idx] = { message_id: id, status: 'duplicate' };
      }
    }
    await storeRejected(tx as unknown as Sql, device.id, rejectedRows);
  });

  const count = (s: MessageStatus) => results.filter((r) => r.status === s).length;
  noteAccepted(ev.id, count('accepted'));
  onIngest?.({ accepted: count('accepted'), rejected: count('rejected'), duplicates: count('duplicate'), protocol });
  return { accepted: count('accepted'), duplicates: count('duplicate'), rejected: count('rejected'), results };
}

/** Device matched to a LoRaWAN uplink by DevEUI (ADR 0016); revoked devices don't match. */
export async function deviceByDevEui(db: Sql, devEui: string): Promise<(DeviceIdentity & { revoked: boolean }) | null> {
  const [d] = await db`SELECT id, device_key, token_hash, revoked_at IS NOT NULL AS revoked FROM devices WHERE dev_eui = ${devEui}`;
  return (d as any) ?? null;
}
