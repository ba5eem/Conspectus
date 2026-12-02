import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Readable } from 'node:stream';
import { z } from 'zod';
import { randomToken, sha256 } from '#shared/crypto.ts';
import { parseCsv } from '#shared/csv.ts';
import { csvHeader, csvLine, jsonlLine } from '#shared/exportrows.ts';
import { normalizeDevEui } from '#shared/lorawan.ts';
import { telemetrySchemaDef, ENVELOPE_KEYS, type TelemetrySchema } from '#shared/telemetry.ts';
import { HttpError, UUID_RE, parseBody, type Ctx } from '../context.ts';
import { loadEventFor, needFor, type Need } from '../access.ts';
import { requireUser } from './auth.ts';
import { assertReportingInterval } from '../tierlimits.ts';
import { acceptedCount, forgetAccepted } from '../ingest-core.ts';

const DEVICE_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
export const deviceSchema = z.object({
  deviceId: z.string().regex(DEVICE_KEY_RE, 'device id: letters, digits, . _ : -; max 64 chars'),
  name: z.string().max(120).default(''),
  description: z.string().max(500).default(''),
  /** LoRaWAN DevEUI (16 hex digits) for network-server integrations (ADR 0016). */
  devEui: z.string().trim().optional().transform((v, c) => {
    if (!v) return undefined;
    const n = normalizeDevEui(v);
    if (!n) { c.addIssue({ code: 'custom', message: 'devEui must be 16 hexadecimal digits' }); return z.NEVER; }
    return n;
  }),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
  /** Expected reporting interval (S21): overrides the event's for online status and offline rules. */
  expectedIntervalSeconds: z.number().int().min(1).max(86_400).optional(),
});

/** Online if a report arrived within 3 expected intervals (at least 60 s); 5 minutes when no interval is set (D7). */
export function onlineWindowMs(deviceInterval: number | null | undefined, eventInterval: number | null | undefined): number {
  const i = deviceInterval ?? eventInterval;
  return i ? Math.max(60_000, i * 3000) : 5 * 60_000;
}

export async function latestSchema(db: any): Promise<{ version: number; definition: TelemetrySchema } | null> {
  const [row] = await db`SELECT version, definition FROM schema_versions ORDER BY version DESC LIMIT 1`;
  return row ? { version: row.version, definition: row.definition } : null;
}

/** Map state snapshot: device positions and latest values, plus counters. */
export async function loadState(ev: any, db: any) {
  const rows = await db`
    SELECT d.device_key, d.name, d.revoked_at, d.manual_lat, d.manual_lon, d.expected_interval_seconds, d.simulated, d.icon, d.color,
           s.measured_at, s.received_at, ST_Y(s.geom) AS lat, ST_X(s.geom) AS lon, s.values, s.message_count, s.late_count,
           (SELECT coalesce(array_agg(m.group_id::text), '{}') FROM device_group_members m WHERE m.device_id = d.id) AS group_ids
    FROM devices d LEFT JOIN device_state s ON s.device_id = d.id ORDER BY d.device_key`;
  const groups = await db`SELECT id, name, color FROM device_groups ORDER BY name`;
  const altField = (await latestSchema(db))?.definition.mapping.altitude;
  const [counts] = await db`SELECT
    ${await acceptedCount(ev.id, db)}::int AS accepted,
    (SELECT count(*)::int FROM telemetry_raw WHERE processed_at IS NULL) AS pending,
    (SELECT count(*)::int FROM telemetry_rejected) AS rejected,
    (SELECT count(*)::int FROM alerts) AS alerts`;
  const now = Date.now();
  return {
    event: { id: ev.id, state: ev.state, mapCenter: { lat: ev.map_center_lat, lon: ev.map_center_lon, zoom: ev.map_zoom } },
    counts,
    devices: rows.map((r: any) => {
      const lat = r.lat ?? r.manual_lat;
      const lon = r.lon ?? r.manual_lon;
      return {
        deviceId: r.device_key, name: r.name, revoked: r.revoked_at !== null,
        position: lat === null || lat === undefined ? null : { lat, lon, source: r.lat !== null ? 'telemetry' : 'manual' },
        lastMeasuredAt: r.measured_at, lastReceivedAt: r.received_at, values: r.values ?? {},
        messageCount: Number(r.message_count ?? 0), lateCount: Number(r.late_count ?? 0),
        online: r.received_at ? now - new Date(r.received_at).getTime() < onlineWindowMs(r.expected_interval_seconds, ev.expected_interval_seconds) : false,
        expectedIntervalSeconds: r.expected_interval_seconds ?? ev.expected_interval_seconds ?? null,
        groupIds: r.group_ids,
        simulated: !!r.simulated, icon: r.icon ?? null, color: r.color ?? null,
        ...(altField && typeof r.values?.[altField] === 'number' ? { altitude: r.values[altField] } : {}),
      };
    }),
    groups: groups.map((g: any) => ({ id: g.id, name: g.name, color: g.color })),
  };
}

/** Alerts with lifecycle (S21). `status`: current = open or acknowledged and not historical. */
export async function loadAlerts(db: any, status?: string, id?: number) {
  const where = id !== undefined ? db`a.id = ${id}`
    : status === 'current' ? db`a.status <> 'resolved' AND NOT a.historical`
    : status === 'historical' ? db`a.historical`
    : status ? db`a.status = ${status}` : db`true`;
  const rows = await db`
    SELECT a.*, d.device_key, o.device_key AS other_device_key
    FROM alerts a JOIN devices d ON d.id = a.device_id LEFT JOIN devices o ON o.id = a.other_device_id
    WHERE ${where} ORDER BY a.id DESC LIMIT 200`;
  return rows.map((a: any) => ({
    id: Number(a.id), kind: a.kind, deviceId: a.device_key, geofenceId: a.geofence_id, ruleId: a.rule_id, measuredAt: a.measured_at,
    receivedAt: a.received_at, value: a.value, message: a.message, createdAt: a.created_at,
    severity: a.severity ?? 'warning', status: a.status ?? 'open', historical: !!a.historical,
    acknowledgedAt: a.acknowledged_at ?? null, acknowledgedBy: a.acknowledged_by ?? null, resolvedAt: a.resolved_at ?? null, resolution: a.resolution ?? null,
    otherDeviceId: a.other_device_key ?? null,
  }));
}

const newDeviceToken = () => `cxd_${randomToken(24)}`;

/**
 * Creates a device with a fresh credential, enforcing the free-beta device cap under a lock (S20).
 * Shared by manual and CSV registration and by self-enrollment (S22). Returns the token once.
 */
export async function createDevice(ctx: Ctx, db: any, d: z.output<typeof deviceSchema>, opts: { enrolledVia?: string; groupId?: string | null; beforeInsert?: (tx: any) => Promise<void> } = {}) {
  if ((d.latitude === undefined) !== (d.longitude === undefined)) throw new HttpError(400, 'invalid_location', 'give both latitude and longitude');
  const token = newDeviceToken();
  const max = ctx.cfg.beta.maxDevicesPerEvent;
  const row = await db.begin(async (tx: any) => {
    // Free beta (SPEC §4): at most N active (non-revoked) devices per event, checked under a lock.
    await tx`SELECT pg_advisory_xact_lock(7101)`;
    const [{ n }] = await tx`SELECT count(*)::int AS n FROM devices WHERE revoked_at IS NULL`;
    if (n >= max) throw new HttpError(409, 'beta_limit', `the free beta allows at most ${max} active devices per event (revoke unused devices to free a slot)`, { limit: 'devices', max });
    if (opts.beforeInsert) await opts.beforeInsert(tx);
    const [r] = await tx`
      INSERT INTO devices (device_key, name, description, token_hash, token_prefix, manual_lat, manual_lon, dev_eui, expected_interval_seconds, enrolled_via)
      VALUES (${d.deviceId}, ${d.name}, ${d.description}, ${sha256(token)}, ${token.slice(0, 10)}, ${d.latitude ?? null}, ${d.longitude ?? null}, ${d.devEui ?? null}, ${d.expectedIntervalSeconds ?? null}, ${opts.enrolledVia ?? null})
      ON CONFLICT DO NOTHING RETURNING id, device_key`;
    if (!r) throw new HttpError(409, 'device_exists', `device "${d.deviceId}"${d.devEui ? ` or DevEUI ${d.devEui}` : ''} already exists`); // rolls back beforeInsert
    if (opts.groupId) await tx`INSERT INTO device_group_members (group_id, device_id) VALUES (${opts.groupId}, ${r.id}) ON CONFLICT DO NOTHING`;
    return r;
  });
  if (!row) throw new HttpError(409, 'device_exists', `device "${d.deviceId}"${d.devEui ? ` or DevEUI ${d.devEui}` : ''} already exists`);
  return { deviceId: d.deviceId, token };
}


export function registerResearch(app: FastifyInstance, ctx: Ctx): void {
  /** Owner check + live event DB handle for every research route. */
  /** Caller's role check (ADR 0017): reads need view, writes need edit unless stated. */
  async function scope(req: FastifyRequest, need: Need = needFor(req)) {
    const user = await requireUser(ctx, req);
    const { ev, role } = await loadEventFor(ctx, req, user, (req.params as { id: string }).id, need);
    return { user, ev, role, db: ctx.eventDbs.get(ev) };
  }

  // ---- Telemetry schema (versioned) ----
  app.get('/api/events/:id/schema', async (req) => {
    const { db } = await scope(req);
    return { schema: await latestSchema(db) };
  });
  /** Schema history (SPEC §11): every version stays, and each message keeps the version it was validated with. */
  app.get('/api/events/:id/schema/versions', async (req) => {
    const { db } = await scope(req);
    const rows = await db`SELECT v.version, v.created_at, jsonb_array_length(v.definition -> 'fields') AS fields,
        (SELECT count(*)::int FROM telemetry_raw r WHERE r.schema_version = v.version) AS messages
      FROM schema_versions v ORDER BY v.version DESC LIMIT 50`;
    return { versions: rows.map((r: any) => ({ version: r.version, createdAt: r.created_at, fields: r.fields, messages: r.messages })) };
  });
  app.put('/api/events/:id/schema', async (req) => {
    const { db } = await scope(req);
    const def = parseBody(telemetrySchemaDef, req.body);
    const [row] = await db`INSERT INTO schema_versions (definition) VALUES (${db.json(def as any)}) RETURNING version`;
    return { schema: { version: row.version, definition: def } };
  });

  // ---- Devices ----
  const insertDevice = (db: any, d: z.output<typeof deviceSchema>) => createDevice(ctx, db, d);

  app.get('/api/events/:id/devices', async (req) => {
    const { db, role } = await scope(req);
    const rows = await db`
      SELECT d.device_key, d.name, d.description, d.token_prefix, d.manual_lat, d.manual_lon, d.revoked_at, d.created_at, d.dev_eui, d.simulated,
             coalesce(array_agg(g.name ORDER BY g.name) FILTER (WHERE g.id IS NOT NULL), '{}') AS groups
      FROM devices d LEFT JOIN device_group_members m ON m.device_id = d.id LEFT JOIN device_groups g ON g.id = m.group_id
      GROUP BY d.id ORDER BY d.device_key`;
    return {
      devices: rows.map((r: any) => ({
        deviceId: r.device_key, name: r.name, description: r.description, tokenPrefix: role === 'observer' ? null : r.token_prefix,
        location: r.manual_lat === null ? null : { lat: r.manual_lat, lon: r.manual_lon }, revokedAt: r.revoked_at, createdAt: r.created_at, devEui: r.dev_eui, groups: r.groups, simulated: !!r.simulated,
      })),
    };
  });

  app.post('/api/events/:id/devices', async (req, reply) => {
    const { ev, db } = await scope(req);
    const body = parseBody(deviceSchema, req.body);
    assertReportingInterval(ev.tier, body.expectedIntervalSeconds, 'device reporting interval');
    const created = await insertDevice(db, body);
    reply.code(201);
    return { device: created, note: 'Store this token now; it is shown only once.' };
  });

  /** CSV columns: device_id,name,description,latitude,longitude,dev_eui,group (header required; dev_eui and group optional; group: names separated by ';'). */
  app.post('/api/events/:id/devices/csv', async (req, reply) => {
    const { ev, db } = await scope(req);
    const text = typeof req.body === 'string' ? req.body : parseBody(z.object({ csv: z.string() }), req.body).csv;
    const rows = parseCsv(text);
    if (rows.length < 2) throw new HttpError(400, 'invalid_csv', 'CSV needs a header row and at least one device');
    if (rows.length > 1001) throw new HttpError(413, 'too_many_rows', 'at most 1000 devices per upload');
    const header = rows[0].map((h) => h.trim().toLowerCase());
    const col = (n: string) => header.indexOf(n);
    if (col('device_id') < 0) throw new HttpError(400, 'invalid_csv', 'header must include device_id');
    const [{ active }] = await db`SELECT count(*)::int AS active FROM devices WHERE revoked_at IS NULL`;
    const max = ctx.cfg.beta.maxDevicesPerEvent;
    if (active + rows.length - 1 > max) {
      throw new HttpError(409, 'beta_limit', `this upload would give the event ${active + rows.length - 1} active devices; the free beta allows at most ${max}`, { limit: 'devices', max, active });
    }
    const created: { deviceId: string; token: string }[] = [];
    const errors: { line: number; error: string }[] = [];
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      const cell = (n: string) => (col(n) >= 0 ? (r[col(n)] ?? '').trim() : '');
      const num = (n: string) => (cell(n) === '' ? undefined : Number(cell(n)));
      const parsed = deviceSchema.safeParse({
        deviceId: cell('device_id'), name: cell('name'), description: cell('description'),
        latitude: num('latitude'), longitude: num('longitude'), devEui: cell('dev_eui') || undefined,
        expectedIntervalSeconds: num('expected_interval_seconds'),
      });
      const groupNames = cell('group').split(';').map((x) => x.trim()).filter(Boolean);
      if (!parsed.success) { errors.push({ line: i + 1, error: parsed.error.issues.map((x) => x.message).join('; ') }); continue; }
      try { assertReportingInterval(ev.tier, parsed.data.expectedIntervalSeconds, 'expected_interval_seconds'); } catch (e) { errors.push({ line: i + 1, error: (e as Error).message }); continue; }
      try {
        created.push(await insertDevice(db, parsed.data));
        for (const gname of groupNames.slice(0, 10)) {
          if (gname.length > 60) continue;
          const [g] = await db`INSERT INTO device_groups (name) VALUES (${gname}) ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name RETURNING id`;
          await db`INSERT INTO device_group_members (group_id, device_id) SELECT ${g.id}, id FROM devices WHERE device_key = ${parsed.data.deviceId} ON CONFLICT DO NOTHING`;
        }
      } catch (e) {
        errors.push({ line: i + 1, error: (e as Error).message });
      }
    }
    reply.code(created.length ? 201 : 400);
    return { created, errors, note: 'Store these tokens now; they are shown only once.' };
  });

  app.post('/api/events/:id/devices/:deviceId/revoke', async (req) => {
    const { db } = await scope(req);
    const { deviceId } = req.params as { deviceId: string };
    const rows = await db`UPDATE devices SET revoked_at = COALESCE(revoked_at, now()) WHERE device_key = ${deviceId} RETURNING revoked_at`;
    if (!rows.length) throw new HttpError(404, 'not_found');
    return { deviceId, revokedAt: rows[0].revoked_at };
  });

  app.post('/api/events/:id/devices/:deviceId/rotate', async (req) => {
    const { db } = await scope(req);
    const { deviceId } = req.params as { deviceId: string };
    const token = newDeviceToken();
    const rows = await db`UPDATE devices SET previous_token_hash = token_hash, token_hash = ${sha256(token)}, token_prefix = ${token.slice(0, 10)}, revoked_at = NULL
      WHERE device_key = ${deviceId} RETURNING device_key`;
    if (!rows.length) throw new HttpError(404, 'not_found');
    return { device: { deviceId, token } };
  });

  // ---- Live state for the map (also pushed over /api/events/:id/live) ----
  app.get('/api/events/:id/state', async (req) => {
    const { ev, db } = await scope(req);
    return loadState(ev, db);
  });

  app.get('/api/events/:id/telemetry', async (req) => {
    const { db } = await scope(req);
    const q = req.query as { device?: string; limit?: string };
    const limit = Math.min(Math.max(Number(q.limit ?? 50) || 50, 1), 500);
    const rows = await db`
      SELECT d.device_key, r.message_id, r.measured_at, r.received_at, r.is_test, r.payload
      FROM telemetry_raw r JOIN devices d ON d.id = r.device_id
      WHERE ${q.device ? db`d.device_key = ${q.device}` : db`true`}
      ORDER BY r.measured_at DESC LIMIT ${limit}`;
    return { messages: rows.map((r: any) => ({ deviceId: r.device_key, messageId: r.message_id, measuredAt: r.measured_at, receivedAt: r.received_at, isTest: r.is_test, payload: r.payload })) };
  });

  /**
   * Live telemetry inspector (S23, SPEC §12): accepted and rejected messages interleaved, plus per-device
   * connection status, last seen, measured reporting interval and last refusal. Bounded queries only.
   */
  app.get('/api/events/:id/inspector', async (req) => {
    const { ev, db, role } = await scope(req);
    const accepted = await db`
      SELECT d.device_key, r.message_id, r.measured_at, r.received_at, r.is_test, r.schema_version, r.payload
      FROM telemetry_raw r JOIN devices d ON d.id = r.device_id ORDER BY r.id DESC LIMIT 40`;
    const rejected = await db`
      SELECT x.id, d.device_key, x.received_at, x.errors, x.payload FROM telemetry_rejected x LEFT JOIN devices d ON d.id = x.device_id ORDER BY x.id DESC LIMIT 20`;
    const devices = await db`
      SELECT d.device_key, d.simulated, d.revoked_at, d.expected_interval_seconds, s.received_at, s.measured_at, s.message_count,
        (SELECT count(*)::int FROM telemetry_raw r WHERE r.device_id = d.id AND r.received_at > now() - interval '10 minutes') AS recent,
        -- Latest 20 arrivals through (device_id, received_at): bounded for devices that stopped reporting long ago.
        (SELECT EXTRACT(EPOCH FROM (max(t.measured_at) - min(t.measured_at))) / NULLIF(count(*) - 1, 0)
           FROM (SELECT measured_at FROM telemetry_raw r WHERE r.device_id = d.id ORDER BY r.received_at DESC LIMIT 20) t) AS mean_interval_s
      FROM devices d LEFT JOIN device_state s ON s.device_id = d.id ORDER BY d.device_key LIMIT 200`;
    const conn = role === 'observer' ? [] : await Promise.all(devices.map((d: any) => ctx.redis.hgetall(`ev:${ev.id}:conn:${d.device_key}`)));
    const now = Date.now();
    const recent = [
      ...accepted.map((r: any) => ({ kind: 'accepted', deviceId: r.device_key, messageId: r.message_id, measuredAt: r.measured_at, receivedAt: r.received_at,
        delaySeconds: Math.round((new Date(r.received_at).getTime() - new Date(r.measured_at).getTime()) / 100) / 10, test: r.is_test, schemaVersion: r.schema_version, payload: r.payload })),
      ...rejected.map((r: any) => ({ kind: 'rejected', deviceId: r.device_key, receivedAt: r.received_at, errors: r.errors, payload: role === 'observer' ? undefined : r.payload })),
    ].sort((a, b) => new Date(b.receivedAt).getTime() - new Date(a.receivedAt).getTime()).slice(0, 50);
    return {
      recent,
      devices: devices.map((d: any, i: number) => ({
        deviceId: d.device_key, simulated: !!d.simulated, revoked: !!d.revoked_at,
        online: d.received_at ? now - new Date(d.received_at).getTime() < onlineWindowMs(d.expected_interval_seconds, ev.expected_interval_seconds) : false,
        lastReceivedAt: d.received_at, lastMeasuredAt: d.measured_at, messageCount: Number(d.message_count ?? 0), messagesLast10Min: d.recent,
        meanIntervalSeconds: d.mean_interval_s === null ? null : Math.round(Number(d.mean_interval_s) * 10) / 10,
        expectedIntervalSeconds: d.expected_interval_seconds ?? ev.expected_interval_seconds ?? null,
        lastProtocol: conn[i]?.last_ok_protocol ?? (d.simulated ? 'sim' : null),
        lastFailure: conn[i]?.last_fail_at ? { at: conn[i].last_fail_at, reason: conn[i].last_fail_reason, protocol: conn[i].last_fail_protocol } : null,
      })),
    };
  });

  /** Recent history for the device panel (S23): numeric series (sampled to ≤ 300 points), trail, alerts. */
  app.get('/api/events/:id/devices/:deviceId/series', async (req) => {
    const { db } = await scope(req);
    const { deviceId } = req.params as { deviceId: string };
    const minutes = Math.min(Math.max(Number((req.query as any).minutes ?? 60) || 60, 5), 72 * 60);
    const [d] = await db`SELECT id FROM devices WHERE device_key = ${deviceId}`;
    if (!d) throw new HttpError(404, 'not_found');
    const schema = await latestSchema(db);
    const numeric = (schema?.definition.fields ?? []).filter((f) => (f.type === 'number' || f.type === 'integer') && f.visualization !== 'none').map((f) => f.name).slice(0, 12);
    const rows = await db.begin('read only', async (tx: any) => {
      await tx`SET LOCAL statement_timeout = '5s'`;
      const [{ n }] = await tx`SELECT count(*)::int AS n FROM telemetry_raw WHERE device_id = ${d.id} AND measured_at > now() - ${minutes + ' minutes'}::interval`;
      const stride = Math.max(1, Math.ceil(n / 300));
      return tx`SELECT measured_at, payload, lat, lon FROM (
          SELECT measured_at, payload, lat, lon, row_number() OVER (ORDER BY measured_at) AS rn
          FROM telemetry_raw WHERE device_id = ${d.id} AND measured_at > now() - ${minutes + ' minutes'}::interval) t
        WHERE (rn - 1) % ${stride} = 0 ORDER BY measured_at`;
    });
    const series: Record<string, [string, number][]> = Object.fromEntries(numeric.map((f) => [f, []]));
    for (const r of rows) for (const f of numeric) { const v = r.payload[f]; if (typeof v === 'number') series[f].push([r.measured_at, v]); }
    const alerts = (await loadAlerts(db)).filter((a: any) => a.deviceId === deviceId).slice(0, 8);
    return { minutes, series, trail: rows.filter((r: any) => r.lat !== null).map((r: any) => [r.lon, r.lat]), alerts, sampled: rows.length };
  });

  app.get('/api/events/:id/rejected', async (req) => {
    const { db } = await scope(req);
    const rows = await db`SELECT id, received_at, errors, payload FROM telemetry_rejected ORDER BY id DESC LIMIT 100`;
    return { rejected: rows };
  });

  // ---- Geofences ----
  const geofenceSchema = z.object({
    name: z.string().trim().min(1).max(80),
    coordinates: z.array(z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)])).min(3).max(500),
  });
  app.get('/api/events/:id/geofences', async (req) => {
    const { db } = await scope(req);
    const rows = await db`SELECT id, name, active, ST_AsGeoJSON(geom)::json AS geometry, created_at FROM geofences ORDER BY created_at`;
    return { geofences: rows };
  });
  app.post('/api/events/:id/geofences', async (req, reply) => {
    const { db } = await scope(req);
    const b = parseBody(geofenceSchema, req.body);
    const ring = [...b.coordinates];
    const [f, l] = [ring[0], ring[ring.length - 1]];
    if (f[0] !== l[0] || f[1] !== l[1]) ring.push(f);
    if (ring.length < 4) throw new HttpError(400, 'invalid_polygon', 'polygon needs at least 3 distinct points');
    const geojson = JSON.stringify({ type: 'Polygon', coordinates: [ring] });
    const [valid] = await db`SELECT ST_IsValid(ST_GeomFromGeoJSON(${geojson})) AS ok`;
    if (!valid.ok) throw new HttpError(400, 'invalid_polygon', 'polygon is self-intersecting or degenerate');
    const [row] = await db`INSERT INTO geofences (name, geom) VALUES (${b.name}, ST_SetSRID(ST_GeomFromGeoJSON(${geojson}), 4326))
      RETURNING id, name, active, ST_AsGeoJSON(geom)::json AS geometry`;
    reply.code(201);
    return { geofence: row };
  });
  app.delete('/api/events/:id/geofences/:gid', async (req) => {
    const { db } = await scope(req);
    const { gid } = req.params as { gid: string };
    if (!UUID_RE.test(gid)) throw new HttpError(404, 'not_found');
    await db`DELETE FROM geofences WHERE id = ${gid}`;
    return { ok: true };
  });

  // ---- Alert rules (S21, ADR 0027) ----
  const target = {
    /** Target (ADR 0022): one device, one group, or neither for all devices. */
    deviceId: z.string().regex(DEVICE_KEY_RE).optional(),
    groupId: z.string().uuid().optional(),
  };
  const common = {
    name: z.string().trim().min(1).max(80),
    severity: z.enum(['info', 'warning', 'critical']).default('warning'),
    cooldownSeconds: z.number().int().min(0).max(86_400).default(0),
    persistenceSeconds: z.number().int().min(0).max(86_400).default(0),
    active: z.boolean().default(true),
    ...target,
  };
  const FIELD = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,62}$/);
  const ruleSchema = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('threshold'), field: FIELD, op: z.enum(['>', '>=', '<', '<=']), threshold: z.number(), ...common }),
    z.object({ kind: z.literal('condition'), field: FIELD, op: z.enum(['=', '!=', 'contains', 'not_contains', 'is_true', 'is_false']), value: z.string().max(256).optional(), ...common }),
    z.object({ kind: z.literal('offline'), durationSeconds: z.number().int().min(10).max(604_800), ...common }),
    z.object({ kind: z.literal('dwell'), geofenceId: z.string().uuid(), durationSeconds: z.number().int().min(1).max(604_800), ...common }),
    z.object({ kind: z.literal('proximity'), distanceMeters: z.number().positive().max(100_000), otherGroupId: z.string().uuid().optional(), ...common }),
  ]).refine((r) => !(r.deviceId && r.groupId), 'target either a device or a group, not both');

  const ruleDto = (r: any) => ({
    id: r.id, name: r.name, kind: r.kind, severity: r.severity, active: r.active,
    cooldownSeconds: r.cooldown_seconds, persistenceSeconds: r.persistence_seconds,
    field: r.field, op: r.op, threshold: r.threshold, value: r.value_text, durationSeconds: r.duration_seconds,
    geofenceId: r.geofence_id, geofence: r.geofence_name ?? null, distanceMeters: r.distance_m, otherGroupId: r.other_group_id,
    target: r.target_device ? { deviceId: r.target_device } : r.target_group_id ? { groupId: r.target_group_id, group: r.target_group } : null,
  });
  const loadRules = (db: any) => db`
    SELECT r.*, d.device_key AS target_device, g.name AS target_group, f.name AS geofence_name
    FROM alert_rules r LEFT JOIN devices d ON d.id = r.target_device_id LEFT JOIN device_groups g ON g.id = r.target_group_id
    LEFT JOIN geofences f ON f.id = r.geofence_id ORDER BY r.created_at`;

  app.get('/api/events/:id/rules', async (req) => {
    const { db } = await scope(req);
    return { rules: (await loadRules(db)).map(ruleDto) };
  });
  app.post('/api/events/:id/rules', async (req, reply) => {
    const { db } = await scope(req);
    // Rules created before S21 have no kind: they are threshold rules (API stays backward compatible).
    const raw = req.body && typeof req.body === 'object' && !('kind' in (req.body as object)) ? { ...(req.body as object), kind: 'threshold' } : req.body;
    const b = parseBody(ruleSchema, raw);
    const schema = await latestSchema(db);
    const fieldDef = 'field' in b ? schema?.definition.fields.find((x) => x.name === b.field) : undefined;
    if (b.kind === 'threshold' && (!fieldDef || (fieldDef.type !== 'number' && fieldDef.type !== 'integer'))) {
      throw new HttpError(400, 'invalid_field', `"${b.field}" is not a numeric field in the current schema`);
    }
    if (b.kind === 'condition') {
      if (!fieldDef) throw new HttpError(400, 'invalid_field', `"${b.field}" is not a field in the current schema`);
      const boolOp = b.op === 'is_true' || b.op === 'is_false';
      if (boolOp !== (fieldDef.type === 'boolean')) throw new HttpError(400, 'invalid_condition', boolOp ? 'is_true/is_false need a boolean field' : 'use is_true/is_false for boolean fields');
      if (!boolOp && (b.value === undefined || b.value === '')) throw new HttpError(400, 'invalid_condition', 'a comparison value is required');
      if (fieldDef.enum && (b.op === '=' || b.op === '!=') && !fieldDef.enum.includes(b.value!)) throw new HttpError(400, 'invalid_condition', `value must be one of ${fieldDef.enum.join(', ')}`);
    }
    if (b.kind === 'dwell' && !(await db`SELECT 1 FROM geofences WHERE id = ${b.geofenceId}`).length) throw new HttpError(400, 'unknown_geofence', 'no such geofence');
    if (b.kind === 'proximity' && b.otherGroupId && !(await db`SELECT 1 FROM device_groups WHERE id = ${b.otherGroupId}`).length) throw new HttpError(400, 'unknown_group', 'no such group');
    let deviceUuid: string | null = null;
    if (b.deviceId) {
      const [d] = await db`SELECT id FROM devices WHERE device_key = ${b.deviceId}`;
      if (!d) throw new HttpError(400, 'unknown_device', `no device ${b.deviceId}`);
      deviceUuid = d.id;
    }
    if (b.groupId && !(await db`SELECT 1 FROM device_groups WHERE id = ${b.groupId}`).length) throw new HttpError(400, 'unknown_group', 'no such group');
    const x: any = b;
    const [row] = await db`INSERT INTO alert_rules (name, kind, severity, cooldown_seconds, persistence_seconds, active, field, op, threshold,
        value_text, duration_seconds, geofence_id, distance_m, other_group_id, target_device_id, target_group_id)
      VALUES (${b.name}, ${b.kind}, ${b.severity}, ${b.cooldownSeconds}, ${b.persistenceSeconds}, ${b.active}, ${x.field ?? null}, ${x.op ?? '-'},
        ${x.threshold ?? null}, ${x.value ?? null}, ${x.durationSeconds ?? null}, ${x.geofenceId ?? null}, ${x.distanceMeters ?? null},
        ${x.otherGroupId ?? null}, ${deviceUuid}, ${b.groupId ?? null})
      RETURNING id`;
    reply.code(201);
    return { rule: ruleDto((await loadRules(db)).find((r: any) => r.id === row.id)) };
  });
  /** Enable/disable and tune a rule (D5). Disabling resolves its open alerts and resets its state. */
  app.patch('/api/events/:id/rules/:rid', async (req) => {
    const { db } = await scope(req);
    const { rid } = req.params as { rid: string };
    if (!UUID_RE.test(rid)) throw new HttpError(404, 'not_found');
    const b = parseBody(z.object({
      active: z.boolean().optional(), name: common.name.optional(), severity: z.enum(['info', 'warning', 'critical']).optional(),
      cooldownSeconds: z.number().int().min(0).max(86_400).optional(), persistenceSeconds: z.number().int().min(0).max(86_400).optional(),
    }).strict(), req.body);
    const [row] = await db.begin(async (tx: any) => {
      const r = await tx`UPDATE alert_rules SET
          active = COALESCE(${b.active ?? null}, active), name = COALESCE(${b.name ?? null}, name), severity = COALESCE(${b.severity ?? null}, severity),
          cooldown_seconds = COALESCE(${b.cooldownSeconds ?? null}, cooldown_seconds), persistence_seconds = COALESCE(${b.persistenceSeconds ?? null}, persistence_seconds),
          updated_at = now()
        WHERE id = ${rid} RETURNING id, active`;
      if (r.length && b.active === false) {
        await tx`UPDATE alerts SET status = 'resolved', resolved_at = now(), resolution = 'rule_removed' WHERE rule_id = ${rid} AND status <> 'resolved'`;
        await tx`DELETE FROM alert_rule_state WHERE rule_id = ${rid}`;
      }
      return r;
    });
    if (!row) throw new HttpError(404, 'not_found');
    return { rule: ruleDto((await loadRules(db)).find((r: any) => r.id === rid)) };
  });
  app.delete('/api/events/:id/rules/:rid', async (req) => {
    const { db } = await scope(req);
    const { rid } = req.params as { rid: string };
    if (!UUID_RE.test(rid)) throw new HttpError(404, 'not_found');
    await db.begin(async (tx: any) => {
      await tx`UPDATE alerts SET status = 'resolved', resolved_at = now(), resolution = 'rule_removed' WHERE rule_id = ${rid} AND status <> 'resolved'`;
      await tx`DELETE FROM alert_rules WHERE id = ${rid}`;
    });
    return { ok: true };
  });

  // ---- Alerts: current, acknowledged, resolved, historical (S21) ----
  app.get('/api/events/:id/alerts', async (req) => {
    const { db } = await scope(req);
    const q = req.query as { status?: string };
    const status = ['current', 'open', 'acknowledged', 'resolved', 'historical'].includes(q.status ?? '') ? q.status : undefined;
    return { alerts: await loadAlerts(db, status) };
  });
  for (const action of ['acknowledge', 'resolve'] as const) {
    app.post(`/api/events/:id/alerts/:aid/${action}`, async (req) => {
      const { user, db } = await scope(req, 'edit');
      const aid = Number((req.params as { aid: string }).aid);
      if (!Number.isSafeInteger(aid) || aid < 1) throw new HttpError(404, 'not_found');
      const [row] = action === 'acknowledge'
        ? await db`UPDATE alerts SET status = 'acknowledged', acknowledged_at = now(), acknowledged_by = ${user.email} WHERE id = ${aid} AND status = 'open' RETURNING id`
        : await db`UPDATE alerts SET status = 'resolved', resolved_at = now(), resolution = 'manual',
            acknowledged_at = COALESCE(acknowledged_at, now()), acknowledged_by = COALESCE(acknowledged_by, ${user.email})
          WHERE id = ${aid} AND status <> 'resolved' RETURNING id`;
      if (!row) {
        const [exists] = await db`SELECT status FROM alerts WHERE id = ${aid}`;
        if (!exists) throw new HttpError(404, 'not_found');
        throw new HttpError(409, 'invalid_transition', `alert is already ${exists.status}`);
      }
      const [a] = await loadAlerts(db, undefined, aid);
      return { alert: a };
    });
  }

  // ---- Preflight test data (S20, SPEC §8) ----
  /**
   * Deletes preflight test telemetry only: raw rows flagged is_test at ingestion (measured before the
   * event start) and state derived from them (measured before the start). Research rows have
   * is_test = false by construction, so they cannot match.
   */
  app.post('/api/events/:id/preflight/clear', async (req) => {
    const { user, ev, db } = await scope(req, 'edit');
    const b = parseBody(z.object({ confirm: z.literal('clear-test-data'), includeRejected: z.boolean().default(true) }), req.body ?? {});
    const start = ev.starts_at;
    const counts = await db.begin(async (tx: any) => {
      const [raw] = await tx`WITH d AS (DELETE FROM telemetry_raw WHERE is_test AND measured_at < ${start} RETURNING 1) SELECT count(*)::int AS n FROM d`;
      forgetAccepted(ev.id);
      const [al] = await tx`WITH d AS (DELETE FROM alerts WHERE measured_at < ${start} RETURNING 1) SELECT count(*)::int AS n FROM d`;
      await tx`DELETE FROM device_state WHERE measured_at < ${start}`;
      await tx`DELETE FROM geofence_membership WHERE measured_at < ${start}`;
      await tx`DELETE FROM alert_rule_state WHERE measured_at < ${start}`;
      const [rej] = b.includeRejected
        ? await tx`WITH d AS (DELETE FROM telemetry_rejected WHERE received_at < ${start} RETURNING 1) SELECT count(*)::int AS n FROM d`
        : [{ n: 0 }];
      return { telemetry: raw.n, alerts: al.n, rejected: rej.n };
    });
    await ctx.sql`INSERT INTO audit_log (actor, action, event_id, detail) VALUES (${user.email}, 'event.preflight_cleared', ${ev.id}, ${ctx.sql.json(counts)})`;
    return { cleared: counts, note: 'Only preflight test data (measured before the event start) was removed. Previously generated reports, analytics runs and archives are unchanged; regenerate them if needed.' };
  });

  // ---- Exports (streamed, never stored) ----
  app.get('/api/events/:id/export.jsonl', async (req, reply) => {
    const { ev, db } = await scope(req, 'edit'); // raw exports: administrators and owner
    async function* lines() {
      const cursor = db`
        SELECT d.device_key, r.message_id, r.measured_at, r.received_at, r.schema_version, r.is_test, r.payload, r.payload_text
        FROM telemetry_raw r JOIN devices d ON d.id = r.device_id ORDER BY r.measured_at, r.id`.cursor(500);
      for await (const rows of cursor) yield rows.map((r: any) => jsonlLine(ev.slug, r)).join('');
    }
    reply.header('content-type', 'application/x-ndjson; charset=utf-8');
    reply.header('content-disposition', `attachment; filename="${ev.slug}-telemetry.jsonl"`);
    return reply.send(Readable.from(lines()));
  });

  app.get('/api/events/:id/export.csv', async (req, reply) => {
    const { ev, db } = await scope(req, 'edit'); // raw exports: administrators and owner
    const schema = await latestSchema(db);
    const fields = schema?.definition.fields.map((f) => f.name) ?? [];
    async function* lines() {
      yield csvHeader(fields);
      const cursor = db`
        SELECT d.device_key, r.message_id, r.measured_at, r.received_at, r.schema_version, r.is_test, r.payload
        FROM telemetry_raw r JOIN devices d ON d.id = r.device_id ORDER BY r.measured_at, r.id`.cursor(500);
      for await (const rows of cursor) yield rows.map((r: any) => csvLine(ev.slug, fields, r)).join('');
    }
    reply.header('content-type', 'text/csv; charset=utf-8');
    reply.header('content-disposition', `attachment; filename="${ev.slug}-telemetry.csv"`);
    return reply.send(Readable.from(lines()));
  });

  /** Measured positions as a GeoJSON FeatureCollection (streamed). */
  app.get('/api/events/:id/export.geojson', async (req, reply) => {
    const { ev, db } = await scope(req, 'edit'); // raw exports: administrators and owner
    reply.header('content-type', 'application/geo+json; charset=utf-8');
    reply.header('content-disposition', `attachment; filename="${ev.slug}-locations.geojson"`);
    return reply.send(Readable.from(locationsGeoJson(db, ev.slug)));
  });
}

export async function* locationsGeoJson(db: any, slug: string): AsyncGenerator<string> {
  yield '{"type":"FeatureCollection","features":[\n';
  let first = true;
  const cursor = db`
    SELECT d.device_key, r.message_id, r.measured_at, r.is_test, r.lat, r.lon
    FROM telemetry_raw r JOIN devices d ON d.id = r.device_id WHERE r.lat IS NOT NULL ORDER BY r.measured_at, r.id`.cursor(1000);
  for await (const rows of cursor) {
    let chunk = '';
    for (const r of rows) {
      chunk += `${first ? '' : ',\n'}${JSON.stringify({ type: 'Feature', geometry: { type: 'Point', coordinates: [r.lon, r.lat] }, properties: { event: slug, device_id: r.device_key, message_id: r.message_id, measured_at: new Date(r.measured_at).toISOString(), is_test: r.is_test } })}`;
      first = false;
    }
    yield chunk;
  }
  yield '\n]}\n';
}

