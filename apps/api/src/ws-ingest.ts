import type { FastifyInstance } from 'fastify';
import { diagnoseToken, noteConnection } from './routes/onboarding.ts';
import type { WebSocket } from 'ws';
import { HttpError, type Ctx } from './context.ts';
import {
  MAX_BATCH, authenticateDevice, deviceStillValid, ingestMessages, resolveLiveEvent, storeRejected, unpackMessages,
  type DeviceIdentity, type IngestSummary,
} from './ingest-core.ts';

/**
 * WebSocket ingestion (ADR 0009). One persistent connection per device on the same HTTP port
 * as the API (wss:// once TLS terminates in front of it).
 *
 *   GET /api/v1/ingest/<slug>/ws   with   Authorization: Bearer <device token>
 *     or, for clients that cannot set headers (browsers), send {"type":"auth","token":"..."} first.
 *   server → {"type":"ready", ...}
 *   client → {"type":"telemetry","ref":"r1","messages":[...]}    (or "message": {...})
 *   server → {"type":"ack","ref":"r1","accepted":n,...,"results":[...]}   ONLY after the commit
 *
 * Frames are processed in order, one at a time per connection, so acks arrive in send order.
 * The token never appears in the URL.
 */
export const WS_PATH = '/api/v1/ingest/:slug/ws';
export const MAX_WS_FRAME = 1024 * 1024;
const AUTH_TIMEOUT_MS = 5_000;
const HEARTBEAT_MS = 30_000;
const SWEEP_MS = 3_000;
const MAX_PENDING = 16;

/** Application close codes (4000–4999 are free for applications). */
export const WS_CLOSE = {
  badRequest: 4400, unauthorized: 4401, forbidden: 4403, notFound: 4404, notLive: 4409, tooManyPending: 4429, unavailable: 1011, shutdown: 1001,
} as const;

interface Conn { ws: WebSocket; slug: string; ip: string; eventId?: string; device?: DeviceIdentity; queue: Promise<void>; pending: number; alive: boolean }

const send = (ws: WebSocket, obj: unknown) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(obj)); };
const closeWith = (ws: WebSocket, code: number, reason: string) => { if (ws.readyState === ws.OPEN || ws.readyState === ws.CONNECTING) ws.close(code, reason); };

function closeForError(ws: WebSocket, err: unknown) {
  if (err instanceof HttpError) {
    if (err.status === 404) return closeWith(ws, WS_CLOSE.notFound, 'event not found');
    if (err.status === 409) return closeWith(ws, WS_CLOSE.notLive, err.message.slice(0, 100));
    if (err.status === 401) return closeWith(ws, WS_CLOSE.unauthorized, 'invalid or revoked device token');
    if (err.status === 403) return closeWith(ws, WS_CLOSE.forbidden, 'connection not allowed from this network');
  }
  closeWith(ws, WS_CLOSE.unavailable, 'temporarily unavailable; reconnect and resend');
}

/** Needs @fastify/websocket registered first (app.ts) with maxPayload = MAX_WS_FRAME. */
export function registerWsIngest(app: FastifyInstance, ctx: Ctx): { connectionCount(): number } {
  const conns = new Set<Conn>();

  async function authenticate(conn: Conn, token: string): Promise<void> {
    const ev = await resolveLiveEvent(ctx, conn.slug, conn.ip);
    const device = await authenticateDevice(ctx.eventDbs.get(ev, 'ingest'), token);
    if (!device) {
      const why = await diagnoseToken(ctx.eventDbs.get(ev, 'ingest'), token);
      void noteConnection(ctx, ev.id, why.deviceKey, 'ws', why.reason);
      throw new HttpError(401, 'unauthorized');
    }
    void noteConnection(ctx, ev.id, device.device_key, 'ws');
    conn.eventId = ev.id;
    conn.device = device;
    send(conn.ws, { type: 'ready', event: conn.slug, device_id: device.device_key, max_batch: MAX_BATCH, max_frame_bytes: MAX_WS_FRAME });
  }

  async function handleTelemetry(conn: Conn, frame: any): Promise<void> {
    const ref = typeof frame.ref === 'string' || typeof frame.ref === 'number' ? frame.ref : null;
    const ev = await resolveLiveEvent(ctx, conn.slug, conn.ip);
    if (ev.id !== conn.eventId) throw new HttpError(409, 'event_changed', 'event changed');
    const db = ctx.eventDbs.get(ev, 'ingest');
    if (!(await deviceStillValid(db, conn.device!))) throw new HttpError(401, 'device_revoked');
    const messages = Array.isArray(frame.messages) ? frame.messages : frame.message !== undefined ? unpackMessages(frame.message) : [];
    const envelopeError = messages.length === 0 ? 'empty batch: send "messages": [...] or "message": {...}'
      : messages.length > MAX_BATCH ? `at most ${MAX_BATCH} messages per frame` : null;
    let summary: IngestSummary;
    if (envelopeError) {
      await storeRejected(db, conn.device!.id, [{ errors: [envelopeError], payload: { ...frame, messages: undefined, message: undefined, count: messages.length } }]);
      summary = { accepted: 0, duplicates: 0, rejected: 1, results: [{ message_id: null, status: 'rejected', errors: [envelopeError] }] };
    } else {
      try {
        summary = await ingestMessages(ev, db, conn.device!, messages, 'ws');
      } catch (e) {
        if (e instanceof HttpError && e.status === 429) {
          return send(conn.ws, { type: 'error', ref, code: 'rate_limited', message: e.message, retry_after_s: e.extra.retryAfterSeconds });
        }
        throw e;
      }
    }
    // Sent only now: every "accepted" message is committed.
    send(conn.ws, { type: 'ack', ref, ...summary, received_at: new Date().toISOString() });
  }

  async function handleFrame(conn: Conn, raw: string): Promise<void> {
    let frame: any;
    try { frame = JSON.parse(raw); } catch { frame = null; }
    if (!frame || typeof frame !== 'object' || Array.isArray(frame)) {
      if (conn.device) {
        // Kept for the Data tab's rejected list, like REST and MQTT envelope errors.
        const ev = await resolveLiveEvent(ctx, conn.slug, conn.ip);
        await storeRejected(ctx.eventDbs.get(ev, 'ingest'), conn.device.id, [{ errors: ['frame is not a JSON object'], payload: { raw: raw.slice(0, 1024) } }]);
      }
      return send(conn.ws, { type: 'error', ref: null, code: 'bad_frame', message: 'each frame must be a JSON object with a "type"' });
    }
    const ref = frame.ref ?? null;
    if (!conn.device) {
      if (frame.type !== 'auth' || typeof frame.token !== 'string') return closeWith(conn.ws, WS_CLOSE.unauthorized, 'authenticate first');
      return authenticate(conn, frame.token);
    }
    switch (frame.type) {
      case 'telemetry': return handleTelemetry(conn, frame);
      case 'ping': return send(conn.ws, { type: 'pong', ref });
      case 'auth': return send(conn.ws, { type: 'error', ref, code: 'already_authenticated', message: 'connection is already authenticated' });
      default: return send(conn.ws, { type: 'error', ref, code: 'unknown_type', message: 'type must be "telemetry" or "ping"' });
    }
  }

  // Header auth is checked before the upgrade, so plain HTTP clients get a normal 401/404/409.
  app.get(WS_PATH, {
    websocket: true,
    preValidation: async (req) => {
      const { slug } = req.params as { slug: string };
      const auth = req.headers.authorization ?? '';
      const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
      const ev = await resolveLiveEvent(ctx, slug, req.ip);
      if (token) {
        const device = await authenticateDevice(ctx.eventDbs.get(ev, 'ingest'), token);
        if (!device) {
          const why = await diagnoseToken(ctx.eventDbs.get(ev, 'ingest'), token);
          void noteConnection(ctx, ev.id, why.deviceKey, 'ws', why.reason);
          throw new HttpError(401, 'unauthorized', 'invalid or revoked device token');
        }
        void noteConnection(ctx, ev.id, device.device_key, 'ws');
        (req as any).cxAuth = { eventId: ev.id, device };
      }
    },
  }, (socket, req) => {
    const { slug } = req.params as { slug: string };
    const conn: Conn = { ws: socket, slug, ip: req.ip, queue: Promise.resolve(), pending: 0, alive: true };
    conns.add(conn);
    const pre = (req as any).cxAuth as { eventId: string; device: DeviceIdentity } | undefined;
    let authTimer: NodeJS.Timeout | undefined;
    if (pre) {
      conn.eventId = pre.eventId;
      conn.device = pre.device;
      send(socket, { type: 'ready', event: slug, device_id: pre.device.device_key, max_batch: MAX_BATCH, max_frame_bytes: MAX_WS_FRAME });
    } else {
      authTimer = setTimeout(() => { if (!conn.device) closeWith(socket, WS_CLOSE.unauthorized, 'authentication timeout'); }, AUTH_TIMEOUT_MS);
    }

    socket.on('pong', () => { conn.alive = true; });
    socket.on('message', (data, isBinary) => {
      if (conn.pending >= MAX_PENDING) return closeWith(socket, WS_CLOSE.tooManyPending, `more than ${MAX_PENDING} frames awaiting ack`);
      const raw = isBinary ? Buffer.from(data as Buffer).toString('utf8') : data.toString();
      conn.pending++;
      conn.queue = conn.queue
        .then(() => (socket.readyState === socket.OPEN ? handleFrame(conn, raw) : undefined))
        .catch((err) => {
          // No ack for this frame: the client reconnects and resends (ingestion is idempotent).
          if (!(err instanceof HttpError)) app.log.warn({ code: err?.code }, 'ws ingest failed');
          closeForError(socket, err);
        })
        .finally(() => { conn.pending--; });
    });
    socket.on('close', () => { clearTimeout(authTimer); conns.delete(conn); });
    socket.on('error', (err) => app.log.debug({ err: err.message }, 'ws client error'));
  });

  // Heartbeat: drop half-open connections that stop answering pings.
  const heartbeat = setInterval(() => {
    for (const c of conns) {
      if (!c.alive) { c.ws.terminate(); continue; }
      c.alive = false;
      try { c.ws.ping(); } catch { /* closing */ }
    }
  }, HEARTBEAT_MS);

  // Disconnect devices whose credentials were revoked/rotated or whose event is no longer live.
  const sweep = setInterval(async () => {
    for (const c of conns) {
      if (!c.device) continue;
      try {
        const ev = await resolveLiveEvent(ctx, c.slug, c.ip);
        if (ev.id !== c.eventId) closeWith(c.ws, WS_CLOSE.notLive, 'event changed');
        else if (!(await deviceStillValid(ctx.eventDbs.get(ev, 'ingest'), c.device))) closeWith(c.ws, WS_CLOSE.unauthorized, 'device token revoked or rotated');
      } catch (e) {
        if (e instanceof HttpError) closeForError(c.ws, e);
      }
    }
  }, SWEEP_MS);

  app.addHook('onClose', async () => {
    clearInterval(heartbeat);
    clearInterval(sweep);
    for (const c of conns) closeWith(c.ws, WS_CLOSE.shutdown, 'server shutting down');
  });

  return { connectionCount: () => conns.size };
}
