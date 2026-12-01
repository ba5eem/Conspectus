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

const DEVICE_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const deviceSchema = z.object({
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
});

export async function latestSchema(db: any): Promise<{ version: number; definition: TelemetrySchema } | null> {
  const [row] = await db`SELECT version, definition FROM schema_versions ORDER BY version DESC LIMIT 1`;
  return row ? { version: row.version, definition: row.definition } : null;
}

/** Map state snapshot: device positions and latest values, plus counters. */
export async function loadState(ev: any, db: any) {
  const rows = await db`
    SELECT d.device_key, d.name, d.revoked_at, d.manual_lat, d.manual_lon,
           s.measured_at, s.received_at, ST_Y(s.geom) AS lat, ST_X(s.geom) AS lon, s.values, s.message_count, s.late_count
    FROM devices d LEFT JOIN device_state s ON s.device_id = d.id ORDER BY d.device_key`;
  const [counts] = await db`SELECT
    (SELECT count(*)::int FROM telemetry_raw) AS accepted,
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
        online: r.received_at ? now - new Date(r.received_at).getTime() < 5 * 60_000 : false,
      };
    }),
  };
}

export async function loadAlerts(db: any) {
  const rows = await db`
    SELECT a.id, a.kind, d.device_key, a.geofence_id, a.rule_id, a.measured_at, a.value, a.message, a.created_at
    FROM alerts a JOIN devices d ON d.id = a.device_id ORDER BY a.id DESC LIMIT 200`;
  return rows.map((a: any) => ({ id: Number(a.id), kind: a.kind, deviceId: a.device_key, geofenceId: a.geofence_id, ruleId: a.rule_id, measuredAt: a.measured_at, value: a.value, message: a.message, createdAt: a.created_at }));
}

const newDeviceToken = () => `cxd_${randomToken(24)}`;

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
  app.put('/api/events/:id/schema', async (req) => {
    const { db } = await scope(req);
    const def = parseBody(telemetrySchemaDef, req.body);
    const [row] = await db`INSERT INTO schema_versions (definition) VALUES (${db.json(def as any)}) RETURNING version`;
    return { schema: { version: row.version, definition: def } };
  });

  // ---- Devices ----
  async function insertDevice(db: any, d: z.output<typeof deviceSchema>) {
    if ((d.latitude === undefined) !== (d.longitude === undefined)) throw new HttpError(400, 'invalid_location', 'give both latitude and longitude');
    const token = newDeviceToken();
    const [row] = await db`
      INSERT INTO devices (device_key, name, description, token_hash, token_prefix, manual_lat, manual_lon, dev_eui)
      VALUES (${d.deviceId}, ${d.name}, ${d.description}, ${sha256(token)}, ${token.slice(0, 10)}, ${d.latitude ?? null}, ${d.longitude ?? null}, ${d.devEui ?? null})
      ON CONFLICT DO NOTHING RETURNING device_key`;
    if (!row) throw new HttpError(409, 'device_exists', `device "${d.deviceId}"${d.devEui ? ` or DevEUI ${d.devEui}` : ''} already exists`);
    return { deviceId: d.deviceId, token };
  }

  app.get('/api/events/:id/devices', async (req) => {
    const { db, role } = await scope(req);
    const rows = await db`SELECT device_key, name, description, token_prefix, manual_lat, manual_lon, revoked_at, created_at, dev_eui FROM devices ORDER BY device_key`;
    return {
      devices: rows.map((r: any) => ({
        deviceId: r.device_key, name: r.name, description: r.description, tokenPrefix: role === 'observer' ? null : r.token_prefix,
        location: r.manual_lat === null ? null : { lat: r.manual_lat, lon: r.manual_lon }, revokedAt: r.revoked_at, createdAt: r.created_at, devEui: r.dev_eui,
      })),
    };
  });

  app.post('/api/events/:id/devices', async (req, reply) => {
    const { db } = await scope(req);
    const created = await insertDevice(db, parseBody(deviceSchema, req.body));
    reply.code(201);
    return { device: created, note: 'Store this token now; it is shown only once.' };
  });

  /** CSV columns: device_id,name,description,latitude,longitude,dev_eui (header required; dev_eui optional). */
  app.post('/api/events/:id/devices/csv', async (req, reply) => {
    const { db } = await scope(req);
    const text = typeof req.body === 'string' ? req.body : parseBody(z.object({ csv: z.string() }), req.body).csv;
    const rows = parseCsv(text);
    if (rows.length < 2) throw new HttpError(400, 'invalid_csv', 'CSV needs a header row and at least one device');
    if (rows.length > 1001) throw new HttpError(413, 'too_many_rows', 'at most 1000 devices per upload');
    const header = rows[0].map((h) => h.trim().toLowerCase());
    const col = (n: string) => header.indexOf(n);
    if (col('device_id') < 0) throw new HttpError(400, 'invalid_csv', 'header must include device_id');
    const created: { deviceId: string; token: string }[] = [];
    const errors: { line: number; error: string }[] = [];
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      const cell = (n: string) => (col(n) >= 0 ? (r[col(n)] ?? '').trim() : '');
      const num = (n: string) => (cell(n) === '' ? undefined : Number(cell(n)));
      const parsed = deviceSchema.safeParse({
        deviceId: cell('device_id'), name: cell('name'), description: cell('description'),
        latitude: num('latitude'), longitude: num('longitude'), devEui: cell('dev_eui') || undefined,
      });
      if (!parsed.success) { errors.push({ line: i + 1, error: parsed.error.issues.map((x) => x.message).join('; ') }); continue; }
      try {
        created.push(await insertDevice(db, parsed.data));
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
    const rows = await db`UPDATE devices SET token_hash = ${sha256(token)}, token_prefix = ${token.slice(0, 10)}, revoked_at = NULL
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

  // ---- Threshold rules ----
  const ruleSchema = z.object({
    name: z.string().trim().min(1).max(80),
    field: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,62}$/),
    op: z.enum(['>', '>=', '<', '<=']),
    threshold: z.number(),
  });
  app.get('/api/events/:id/rules', async (req) => {
    const { db } = await scope(req);
    return { rules: await db`SELECT id, name, field, op, threshold, active FROM alert_rules ORDER BY created_at` };
  });
  app.post('/api/events/:id/rules', async (req, reply) => {
    const { db } = await scope(req);
    const b = parseBody(ruleSchema, req.body);
    const schema = await latestSchema(db);
    const f = schema?.definition.fields.find((x) => x.name === b.field);
    if (!f || (f.type !== 'number' && f.type !== 'integer')) throw new HttpError(400, 'invalid_field', `"${b.field}" is not a numeric field in the current schema`);
    const [row] = await db`INSERT INTO alert_rules (name, field, op, threshold) VALUES (${b.name}, ${b.field}, ${b.op}, ${b.threshold})
      RETURNING id, name, field, op, threshold, active`;
    reply.code(201);
    return { rule: row };
  });
  app.delete('/api/events/:id/rules/:rid', async (req) => {
    const { db } = await scope(req);
    const { rid } = req.params as { rid: string };
    if (!UUID_RE.test(rid)) throw new HttpError(404, 'not_found');
    await db`DELETE FROM alert_rules WHERE id = ${rid}`;
    return { ok: true };
  });

  // ---- Alerts ----
  app.get('/api/events/:id/alerts', async (req) => {
    const { db } = await scope(req);
    return { alerts: await loadAlerts(db) };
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

