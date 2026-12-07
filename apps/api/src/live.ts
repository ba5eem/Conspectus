import type { FastifyInstance } from 'fastify';
import type { WebSocket } from 'ws';
import { sha256 } from '#shared/crypto.ts';
import { LIVE_STATES } from '#shared/lifecycle.ts';
import { HttpError, type Ctx } from './context.ts';
import { requireUser, sessionToken } from './routes/auth.ts';
import { accessDenial, loadEventFor } from './access.ts';
import { loadAlerts, loadState } from './routes/research.ts';

/**
 * Live dashboard push (ADR 0010). `GET /api/events/:id/live` upgrades to a WebSocket for the
 * signed-in owner. The event DB announces changes with NOTIFY cx_changed (statement-level
 * triggers, migration 0002), and the API pushes one shared snapshot per event to every open
 * dashboard:
 *
 *   server → {"type":"snapshot","state":{...same as GET /state...},"alerts":[...],"at":"..."}
 *   server → close 4409 when the event leaves the live states, 4401 when the session ends
 *
 * Notifications are coalesced (at most one snapshot per DEBOUNCE_MS per event), and a REFRESH_MS
 * tick re-sends only if something changed (device online flags age, missed notifications).
 */
const DEBOUNCE_MS = 200;
/**
 * At most one snapshot per second per event under continuous traffic (S27 follow-up, ADR 0034). Measured in the
 * browser with 100 devices at the free-tier rate: the 200 ms debounce alone gave ~3.5 full snapshots per second
 * and each re-rendered the whole dashboard and map (frame rate 55 → 20 fps). An isolated change still goes out
 * after DEBOUNCE_MS.
 */
const MIN_SNAPSHOT_INTERVAL_MS = 1000;
const REFRESH_MS = 5_000;
const MAX_PER_EVENT = 20;
const MAX_TOTAL = 200;

export const LIVE_CLOSE = { unauthorized: 4401, forbidden: 4403, notLive: 4409, tooMany: 4429, shutdown: 1001 } as const;

interface Sub { ws: WebSocket; sessionHash: string; userId: string; ip: string }
interface Channel {
  eventId: string;
  subs: Set<Sub>;
  unlisten: (() => Promise<void>) | null;
  timer: NodeJS.Timeout | null;
  computing: boolean;
  dirty: boolean;
  last: string;
  sentAt: number;
}

const closeWith = (ws: WebSocket, code: number, reason: string) => {
  if (ws.readyState === ws.OPEN || ws.readyState === ws.CONNECTING) ws.close(code, reason);
};

/** Browsers always send Origin on a WebSocket upgrade. It must be our own site (CSWSH defence). */
export function originAllowed(origin: string | undefined, host: string | undefined, publicBaseUrl: string): boolean {
  if (!origin) return true; // non-browser client; the session cookie is still required
  try {
    const o = new URL(origin);
    return o.origin === new URL(publicBaseUrl).origin || (host !== undefined && o.host === host);
  } catch {
    return false;
  }
}

export function registerLive(app: FastifyInstance, ctx: Ctx): { subscriberCount(): number } {
  const channels = new Map<string, Channel>();
  let total = 0;

  function teardown(ch: Channel) {
    channels.delete(ch.eventId);
    if (ch.timer) clearTimeout(ch.timer);
    const u = ch.unlisten;
    ch.unlisten = null;
    if (u) void u().catch(() => {});
  }

  function schedule(ch: Channel) {
    if (ch.timer) return;
    const wait = Math.max(DEBOUNCE_MS, MIN_SNAPSHOT_INTERVAL_MS - (Date.now() - ch.sentAt));
    ch.timer = setTimeout(() => { ch.timer = null; void flush(ch); }, wait);
  }

  async function flush(ch: Channel): Promise<void> {
    if (ch.computing) { ch.dirty = true; return; }
    ch.computing = true;
    try {
      const [ev] = await ctx.sql`SELECT * FROM events WHERE id = ${ch.eventId}`;
      if (!ev || !LIVE_STATES.includes(ev.state)) {
        for (const s of ch.subs) closeWith(s.ws, LIVE_CLOSE.notLive, `event is ${ev?.state ?? 'gone'}`);
        teardown(ch);
        return;
      }
      const db = ctx.eventDbs.get(ev);
      const [state, alerts] = await Promise.all([loadState(ev, db), loadAlerts(db)]);
      const body = JSON.stringify({ state, alerts });
      if (body === ch.last) return;
      ch.last = body;
      const frame = `{"type":"snapshot",${body.slice(1, -1)},"at":"${new Date().toISOString()}"}`;
      ch.sentAt = Date.now();
      for (const s of ch.subs) if (s.ws.readyState === s.ws.OPEN) s.ws.send(frame);
    } catch (err) {
      // Transient (event DB restarting): keep subscribers, the next notification or tick retries.
      app.log.warn({ code: (err as any)?.code }, 'live snapshot failed');
    } finally {
      ch.computing = false;
      if (ch.dirty && channels.get(ch.eventId) === ch) { ch.dirty = false; schedule(ch); }
    }
  }

  async function channelFor(ev: any): Promise<Channel> {
    let ch = channels.get(ev.id);
    if (ch) return ch;
    ch = { eventId: ev.id, subs: new Set(), unlisten: null, timer: null, computing: false, dirty: false, last: '', sentAt: 0 };
    channels.set(ev.id, ch);
    const c = ch;
    try {
      const l = await ctx.eventDbs.get(ev).listen('cx_changed', () => schedule(c));
      if (channels.get(ev.id) === c) c.unlisten = l.unlisten; else await l.unlisten();
    } catch (err) {
      // No LISTEN connection: the REFRESH_MS tick still keeps dashboards current.
      app.log.warn({ code: (err as any)?.code }, 'live listen failed');
    }
    return c;
  }

  app.get('/api/events/:id/live', {
    websocket: true,
    preValidation: async (req) => {
      if (!originAllowed(req.headers.origin, req.headers.host, ctx.cfg.publicBaseUrl)) throw new HttpError(403, 'forbidden_origin');
      const user = await requireUser(ctx, req);
      const { ev } = await loadEventFor(ctx, req, user, (req.params as { id: string }).id, 'view');
      ctx.eventDbs.get(ev); // 409 unless the event environment is live
      if (total >= MAX_TOTAL || (channels.get(ev.id)?.subs.size ?? 0) >= MAX_PER_EVENT) throw new HttpError(429, 'too_many_live_connections');
      (req as any).cxLive = { ev, user, sessionHash: sha256(sessionToken(req)!) };
    },
  }, async (socket, req) => {
    const { ev, user, sessionHash } = (req as any).cxLive as { ev: any; user: { id: string }; sessionHash: string };
    const sub: Sub = { ws: socket, sessionHash, userId: user.id, ip: req.ip };
    total++;
    let ch: Channel | null = null;
    socket.on('close', () => {
      total--;
      if (!ch) return;
      ch.subs.delete(sub);
      if (ch.subs.size === 0 && channels.get(ch.eventId) === ch) teardown(ch);
    });
    socket.on('error', () => {});
    socket.on('message', () => {}); // the channel is server → client only
    ch = await channelFor(ev);
    if (socket.readyState !== socket.OPEN) {
      if (ch.subs.size === 0) teardown(ch);
      return;
    }
    ch.subs.add(sub);
    ch.last = ''; // forces the next snapshot out, so the newcomer gets one (others get a harmless repeat)
    await flush(ch);
  });

  // Session re-check and periodic refresh.
  const tick = setInterval(async () => {
    for (const ch of channels.values()) {
      try {
        const hashes = [...new Set([...ch.subs].map((s) => s.sessionHash))];
        if (hashes.length) {
          // The same decision as every HTTP request (accessDenial, #62): session and account valid, a role in the
          // event, and the connection's address inside the event's current dashboard allowlist.
          const rows = await ctx.sql`
            SELECT s.token_hash, CASE WHEN e.owner_id = u.id THEN 'owner' ELSE m.role END AS my_role, e.dashboard_cidrs
            FROM sessions s JOIN users u ON u.id = s.user_id JOIN events e ON e.id = ${ch.eventId}
            LEFT JOIN event_members m ON m.event_id = e.id AND m.email = u.email
            WHERE s.token_hash IN ${ctx.sql(hashes)} AND s.expires_at > now() AND u.suspended_at IS NULL
              AND (e.owner_id = u.id OR m.email IS NOT NULL)`;
          const bySession = new Map(rows.map((r: any) => [r.token_hash, r]));
          for (const s of ch.subs) {
            const r: any = bySession.get(s.sessionHash);
            const denial = accessDenial(r ? r.my_role : null, r ? r.dashboard_cidrs : null, s.ip, 'view');
            if (!denial) continue;
            if (denial.status === 404) closeWith(s.ws, LIVE_CLOSE.unauthorized, 'access ended');
            else closeWith(s.ws, LIVE_CLOSE.forbidden, denial.code);
          }
        }
      } catch { /* control DB blip: try again next tick */ }
      schedule(ch);
    }
  }, REFRESH_MS);

  app.addHook('onClose', async () => {
    clearInterval(tick);
    for (const ch of [...channels.values()]) {
      for (const s of ch.subs) closeWith(s.ws, LIVE_CLOSE.shutdown, 'server shutting down');
      teardown(ch);
    }
  });

  return { subscriberCount: () => total };
}
