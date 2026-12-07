import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { validateSlug } from '#shared/config.ts';
import { LIVE_STATES } from '#shared/lifecycle.ts';
import { HttpError, parseBody, rateLimit, type Ctx } from '../context.ts';
import { loadEventFor } from '../access.ts';
import { MAX_CIDRS, ipAllowed, parseCidr } from '../ipallow.ts';
import { requireUser } from './auth.ts';
import { latestSchema, loadAlerts, loadState } from './research.ts';
import { participantDeviceKeys } from './location.ts';
import { publicAlert } from '../public-alerts.ts';

/**
 * Event visibility and IP restrictions (ADR 0018).
 *  - Owner-only settings: private/public, what a public event shows (positions always; chosen fields;
 *    optionally alerts), and separate CIDR allowlists for the dashboard and for ingestion.
 *  - Public read-only API under /api/public/events/<slug>: no login, rate-limited, no credentials,
 *    no configuration, no exports; returns only what the owner disclosed.
 */
const PUBLIC_RATE = Number(process.env.PUBLIC_RATE_PER_MIN ?? 240);
const FIELD = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;
const settingsSchema = z.object({
  visibility: z.enum(['private', 'public']).optional(),
  public: z.object({ fields: z.array(z.string().regex(FIELD)).max(50).default([]), alerts: z.boolean().default(false) }).optional(),
  dashboardCidrs: z.array(z.string().max(64)).max(MAX_CIDRS).optional(),
  ingestCidrs: z.array(z.string().max(64)).max(MAX_CIDRS).optional(),
});

export function disclosure(ev: any): string[] {
  const p = ev.public_settings ?? { fields: [], alerts: false };
  return [
    'Event name, description, time zone and schedule',
    'Each device\'s ID, name and latest measured position (not manually set locations)',
    p.fields.length ? `Latest values of: ${p.fields.join(', ')}` : 'No telemetry values',
    p.alerts ? 'Alerts: geofence enter/exit (with geofence names), threshold and condition alerts (values only for the fields above), offline, time-in-zone, and proximity between public devices. Rule names and settings are never shown' : 'No alerts',
    'Never: people sharing their phone\'s location (they agreed to be seen by the organiser and invited guests only), device credentials, other telemetry fields, raw data or exports, schema, settings, team, playback history',
  ];
}

export function registerPublic(app: FastifyInstance, ctx: Ctx): void {
  // ---- Owner settings ----
  app.patch('/api/events/:id/visibility', async (req) => {
    const user = await requireUser(ctx, req);
    const { ev } = await loadEventFor(ctx, req, user, (req.params as { id: string }).id, 'own');
    const b = parseBody(settingsSchema, req.body);
    const canon = (list: string[] | undefined, what: string) => {
      if (list === undefined) return undefined;
      const out: string[] = [];
      for (const c of list.map((x) => x.trim()).filter(Boolean)) {
        const p = parseCidr(c);
        if (!p) throw new HttpError(400, 'invalid_cidr', `${what}: "${c}" is not an IP address or CIDR range`);
        if (!out.includes(p)) out.push(p);
      }
      return out;
    };
    const dash = canon(b.dashboardCidrs, 'dashboard allowlist');
    const ingest = canon(b.ingestCidrs, 'ingestion allowlist');
    if (dash && !ipAllowed(req.ip, dash)) {
      throw new HttpError(400, 'would_lock_you_out', `your current address (${req.ip}) is not in the dashboard allowlist; add it first`, { yourIp: req.ip });
    }
    const [row] = await ctx.sql`
      UPDATE events SET
        visibility = COALESCE(${b.visibility ?? null}, visibility),
        public_settings = COALESCE(${b.public ? ctx.sql.json(b.public as any) : null}::jsonb, public_settings),
        dashboard_cidrs = COALESCE(${dash ?? null}::text[], dashboard_cidrs),
        ingest_cidrs = COALESCE(${ingest ?? null}::text[], ingest_cidrs)
      WHERE id = ${ev.id} RETURNING visibility, public_settings, dashboard_cidrs, ingest_cidrs`;
    await ctx.sql`INSERT INTO audit_log (actor, action, event_id, detail) VALUES (${user.email}, 'event.access_settings_changed', ${ev.id},
      ${ctx.sql.json({ visibility: row.visibility, public: row.public_settings, dashboardCidrs: row.dashboard_cidrs, ingestCidrs: row.ingest_cidrs } as any)})`;
    return { visibility: row.visibility, public: row.public_settings, dashboardCidrs: row.dashboard_cidrs, ingestCidrs: row.ingest_cidrs, disclosure: disclosure(row), yourIp: req.ip };
  });

  // ---- Public read-only API ----
  async function loadPublic(req: FastifyRequest, reply: FastifyReply): Promise<any> {
    // Never cacheable by shared caches (#61): the answer depends on the client address (dashboard allowlist)
    // and on settings the owner can change at any moment (visibility, disclosed fields, alerts). A proxy or CDN
    // copy could keep serving a page after it went private or to a network the allowlist excludes.
    reply.header('cache-control', 'private, no-store');
    if (!(await rateLimit(ctx.redis, `rl:pub:${req.ip}`, PUBLIC_RATE, 60))) throw new HttpError(429, 'rate_limited', 'too many requests; slow down');
    const { slug } = req.params as { slug: string };
    if (validateSlug(slug) !== null) throw new HttpError(404, 'not_found');
    const [ev] = await ctx.sql`SELECT * FROM events WHERE slug = ${slug} AND visibility = 'public' AND state NOT IN ('destroying', 'destroyed') ORDER BY created_at DESC LIMIT 1`;
    if (!ev) throw new HttpError(404, 'not_found');
    if (!ipAllowed(req.ip, ev.dashboard_cidrs)) throw new HttpError(403, 'ip_not_allowed', 'this event is only visible from approved networks');
    reply.header('x-robots-tag', 'noindex');
    return ev;
  }

  app.get('/api/public/events/:slug', async (req, reply) => {
    const ev = await loadPublic(req, reply);
    const p = ev.public_settings ?? { fields: [], alerts: false };
    let fields: { name: string; label: string; unit: string | null }[] = [];
    if (LIVE_STATES.includes(ev.state)) {
      const schema = await latestSchema(ctx.eventDbs.get(ev)).catch(() => null);
      const defs = new Map((schema?.definition.fields ?? []).map((f) => [f.name, f]));
      fields = p.fields.filter((f: string) => defs.has(f)).map((f: string) => ({ name: f, label: defs.get(f)!.label ?? f, unit: defs.get(f)!.unit ?? null }));
    }
    return {
      event: { slug: ev.slug, name: ev.name, description: ev.description, timezone: ev.timezone, state: ev.state, startsAt: ev.starts_at, endsAt: ev.ends_at, mapCenter: { lat: ev.map_center_lat, lon: ev.map_center_lon, zoom: ev.map_zoom } },
      shows: { fields, alerts: !!p.alerts },
      disclosure: disclosure(ev),
    };
  });

  app.get('/api/public/events/:slug/state', async (req, reply) => {
    const ev = await loadPublic(req, reply);
    if (!LIVE_STATES.includes(ev.state)) return { devices: [], alerts: [], note: `event is ${ev.state}; no live data yet` };
    const p = ev.public_settings ?? { fields: [], alerts: false };
    const allowed = new Set<string>(p.fields);
    const db = ctx.eventDbs.get(ev);
    const state = await loadState(ev, db);
    // Participants who share their phone's location consented to the organiser and invited guests seeing it,
    // not the public (#56): their devices and alerts never appear here, whether sharing now or before.
    const hidden = await participantDeviceKeys(ctx, ev, db);
    const devices = state.devices.filter((d: any) => !d.revoked && !hidden.has(d.deviceId)).map((d: any) => ({
      deviceId: d.deviceId, name: d.name,
      position: d.position?.source === 'telemetry' ? { lat: d.position.lat, lon: d.position.lon } : null,
      lastMeasuredAt: d.lastMeasuredAt, online: d.online,
      values: Object.fromEntries(Object.entries(d.values ?? {}).filter(([k]) => allowed.has(k))),
    }));
    let alerts: any[] = [];
    if (p.alerts) {
      // Explicit per-kind disclosure policy (#57): stored messages are never shown publicly.
      const [schema, fences] = await Promise.all([latestSchema(db).catch(() => null), db`SELECT id, name FROM geofences`]);
      const ctxPolicy = {
        fields: allowed,
        labels: new Map((schema?.definition.fields ?? []).map((f) => [f.name, f.label ?? f.name])),
        geofences: new Map<string, string>(fences.map((g: any) => [String(g.id), g.name])),
        visible: new Set<string>(devices.map((d: any) => d.deviceId)),
      };
      alerts = (await loadAlerts(db))
        .map((a: any) => publicAlert({ ...a, value: a.value === null || a.value === undefined ? null : Number(a.value) }, ctxPolicy))
        .filter((a: any) => a !== null).slice(0, 50);
    }
    return { devices, alerts };
  });
}
