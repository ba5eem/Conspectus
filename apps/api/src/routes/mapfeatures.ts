import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { HttpError, UUID_RE, parseBody, type Ctx } from '../context.ts';
import { loadEventFor, needFor, type Need } from '../access.ts';
import { requireUser } from './auth.ts';
import { assertReportingInterval } from '../tierlimits.ts';

/**
 * Map features, geofence editing and imports (S24, ADR 0030). Geometry arrives as GeoJSON (the browser
 * converts KML) and is validated twice: shape and size limits here, then PostGIS validity
 * (ST_IsValid) before storing. Limits keep a malicious import from exhausting the event database.
 */
export const LIMITS = { featuresPerEvent: 300, verticesPerFeature: 5000, importFeatures: 200, fencesPerImport: 50, geofencesPerEvent: 100 };

const lon = z.number().min(-180).max(180);
const lat = z.number().min(-90).max(90);
const pos = z.tuple([lon, lat]).or(z.tuple([lon, lat, z.number()]).transform(([a, b]) => [a, b] as [number, number]));
const ringS = z.array(pos).min(4);
const geometry = z.discriminatedUnion('type', [
  z.object({ type: z.literal('Point'), coordinates: pos }),
  z.object({ type: z.literal('LineString'), coordinates: z.array(pos).min(2) }),
  z.object({ type: z.literal('Polygon'), coordinates: z.array(ringS).min(1).max(50) }),
  z.object({ type: z.literal('MultiPoint'), coordinates: z.array(pos).min(1) }),
  z.object({ type: z.literal('MultiLineString'), coordinates: z.array(z.array(pos).min(2)).min(1) }),
  z.object({ type: z.literal('MultiPolygon'), coordinates: z.array(z.array(ringS).min(1)).min(1) }),
]);
type Geometry = z.output<typeof geometry>;

export function vertexCount(g: Geometry): number {
  const c: any = g.coordinates;
  const depth = (x: any): number => (Array.isArray(x[0]) ? 1 + depth(x[0]) : 0);
  const flat = (x: any): number => (typeof x[0] === 'number' ? 1 : x.reduce((s: number, y: any) => s + flat(y), 0));
  return depth(c) >= 0 ? flat(c) : 0;
}
const style = z.object({ color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(), icon: z.enum(['circle', 'triangle', 'square', 'diamond', 'star']).optional() }).default({});
const featureSchema = z.object({
  kind: z.enum(['marker', 'waypoints', 'overlay']),
  name: z.string().trim().min(1).max(120),
  geometry,
  style,
  source: z.string().max(120).optional(),
}).superRefine((f, ctx) => {
  if (f.kind === 'marker' && f.geometry.type !== 'Point') ctx.addIssue({ code: 'custom', message: 'a marker is a Point' });
  if (f.kind === 'waypoints' && f.geometry.type !== 'LineString') ctx.addIssue({ code: 'custom', message: 'a waypoint route is a LineString' });
  if (vertexCount(f.geometry) > LIMITS.verticesPerFeature) ctx.addIssue({ code: 'custom', message: `at most ${LIMITS.verticesPerFeature} vertices per feature` });
});

export function registerMapFeatures(app: FastifyInstance, ctx: Ctx): void {
  async function scope(req: FastifyRequest, need: Need = needFor(req)) {
    const user = await requireUser(ctx, req);
    const { ev } = await loadEventFor(ctx, req, user, (req.params as { id: string }).id, need);
    return { user, ev, db: ctx.eventDbs.get(ev) };
  }
  const featureDto = (r: any) => ({ id: r.id, kind: r.kind, name: r.name, geometry: r.geometry, style: r.style, source: r.source, createdBy: r.created_by, createdAt: r.created_at });
  const assertValid = async (db: any, g: Geometry, what: string) => {
    const [v] = await db`SELECT ST_IsValid(ST_GeomFromGeoJSON(${JSON.stringify(g)})) AS ok, ST_IsValidReason(ST_GeomFromGeoJSON(${JSON.stringify(g)})) AS reason`;
    if (!v.ok) throw new HttpError(400, 'invalid_geometry', `${what}: ${v.reason}`);
  };

  app.get('/api/events/:id/map-features', async (req) => {
    const { db } = await scope(req);
    const rows = await db`SELECT id, kind, name, ST_AsGeoJSON(geom)::json AS geometry, style, source, created_by, created_at FROM map_features ORDER BY created_at LIMIT ${LIMITS.featuresPerEvent}`;
    return { features: rows.map(featureDto), limits: LIMITS };
  });

  /** One feature, or an import batch: { features: [...] } (max 200, all validated before any is stored). */
  app.post('/api/events/:id/map-features', { bodyLimit: 2 * 1024 * 1024 }, async (req, reply) => {
    const { user, db } = await scope(req, 'edit');
    const body = req.body as any;
    const list = parseBody(z.array(featureSchema).min(1).max(LIMITS.importFeatures), Array.isArray(body?.features) ? body.features : [body]);
    const [{ n }] = await db`SELECT count(*)::int AS n FROM map_features`;
    if (n + list.length > LIMITS.featuresPerEvent) throw new HttpError(409, 'too_many_features', `at most ${LIMITS.featuresPerEvent} map features per event (${n} stored)`);
    for (const [i, f] of list.entries()) await assertValid(db, f.geometry, `feature ${i + 1} (${f.name})`);
    const rows = await db.begin(async (tx: any) => {
      const out = [];
      for (const f of list) {
        const [r] = await tx`INSERT INTO map_features (kind, name, geom, style, source, created_by)
          VALUES (${f.kind}, ${f.name}, ST_SetSRID(ST_GeomFromGeoJSON(${JSON.stringify(f.geometry)}), 4326), ${tx.json(f.style)}, ${f.source ?? null}, ${user.email})
          RETURNING id, kind, name, ST_AsGeoJSON(geom)::json AS geometry, style, source, created_by, created_at`;
        out.push(r);
      }
      return out;
    });
    reply.code(201);
    return { features: rows.map(featureDto) };
  });

  app.delete('/api/events/:id/map-features/:fid', async (req) => {
    const { db } = await scope(req, 'edit');
    const { fid } = req.params as { fid: string };
    if (!UUID_RE.test(fid)) throw new HttpError(404, 'not_found');
    const rows = await db`DELETE FROM map_features WHERE id = ${fid} RETURNING 1`;
    if (!rows.length) throw new HttpError(404, 'not_found');
    return { ok: true };
  });

  /**
   * Geofences from an import (polygons only, each validated; all or nothing). Every ring is kept: interior
   * rings are holes (exclusion zones), so a point in a hole is outside the geofence (#74). A MultiPolygon
   * becomes one geofence per polygon, each with its own holes.
   */
  app.post('/api/events/:id/geofences/import', { bodyLimit: 2 * 1024 * 1024 }, async (req, reply) => {
    const { db } = await scope(req, 'edit');
    const b = parseBody(z.object({ geofences: z.array(z.object({ name: z.string().trim().min(1).max(80), geometry })).min(1).max(LIMITS.fencesPerImport) }), req.body);
    const polys: { name: string; rings: [number, number][][] }[] = [];
    for (const g of b.geofences) {
      const rings = g.geometry.type === 'Polygon' ? [g.geometry.coordinates] : g.geometry.type === 'MultiPolygon' ? g.geometry.coordinates : null;
      if (!rings) throw new HttpError(400, 'invalid_geometry', `${g.name}: geofences must be polygons (got ${g.geometry.type})`);
      rings.forEach((r, i) => polys.push({ name: rings.length > 1 ? `${g.name} ${i + 1}` : g.name, rings: r as [number, number][][] }));
    }
    const [{ n }] = await db`SELECT count(*)::int AS n FROM geofences`;
    if (n + polys.length > LIMITS.geofencesPerEvent) throw new HttpError(409, 'too_many_geofences', `at most ${LIMITS.geofencesPerEvent} geofences per event`);
    for (const p of polys) {
      if (p.rings.reduce((n, r) => n + r.length, 0) > LIMITS.verticesPerFeature) throw new HttpError(400, 'invalid_geometry', `${p.name}: too many vertices`);
      if (p.rings.some((r) => r.length < 3)) throw new HttpError(400, 'invalid_geometry', `${p.name}: every ring needs at least 3 points`);
      p.rings = p.rings.map((r) => (r[0][0] === r.at(-1)![0] && r[0][1] === r.at(-1)![1] ? r : [...r, r[0]]));
      // ST_IsValid also rejects holes outside the shell, overlapping holes and self-intersections.
      await assertValid(db, { type: 'Polygon', coordinates: p.rings }, p.name);
    }
    const rows = await db.begin(async (tx: any) => {
      const out = [];
      for (const p of polys) {
        const [r] = await tx`INSERT INTO geofences (name, geom) VALUES (${p.name}, ST_SetSRID(ST_GeomFromGeoJSON(${JSON.stringify({ type: 'Polygon', coordinates: p.rings })}), 4326))
          RETURNING id, name, active, ST_AsGeoJSON(geom)::json AS geometry`;
        out.push(r);
      }
      return out;
    });
    reply.code(201);
    return { geofences: rows };
  });

  /** Rename or enable/disable a geofence (disabled geofences don't trigger alerts). */
  app.patch('/api/events/:id/geofences/:gid', async (req) => {
    const { db } = await scope(req, 'edit');
    const { gid } = req.params as { gid: string };
    if (!UUID_RE.test(gid)) throw new HttpError(404, 'not_found');
    const b = parseBody(z.object({ name: z.string().trim().min(1).max(80).optional(), active: z.boolean().optional() }).strict(), req.body);
    const [row] = await db`UPDATE geofences SET name = COALESCE(${b.name ?? null}, name), active = COALESCE(${b.active ?? null}, active)
      WHERE id = ${gid} RETURNING id, name, active, ST_AsGeoJSON(geom)::json AS geometry`;
    if (!row) throw new HttpError(404, 'not_found');
    return { geofence: row };
  });

  /** Device display and configuration: name, description, icon, colour, manual location, expected interval. */
  app.patch('/api/events/:id/devices/:deviceId', async (req) => {
    const { ev, db } = await scope(req, 'edit');
    const { deviceId } = req.params as { deviceId: string };
    const b = parseBody(z.object({
      name: z.string().max(120).optional(), description: z.string().max(500).optional(),
      icon: z.enum(['circle', 'triangle', 'square', 'diamond', 'star']).nullable().optional(), color: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional(),
      latitude: lat.nullable().optional(), longitude: lon.nullable().optional(), expectedIntervalSeconds: z.number().int().min(1).max(86_400).nullable().optional(),
    }).strict().refine((x) => (x.latitude === undefined) === (x.longitude === undefined), 'give both latitude and longitude'), req.body);
    assertReportingInterval(ev.tier, b.expectedIntervalSeconds, 'device reporting interval');
    const has = (k: string) => k in b;
    const [row] = await db`UPDATE devices SET
        name = ${has('name') ? b.name! : db`name`}, description = ${has('description') ? b.description! : db`description`},
        icon = ${has('icon') ? b.icon ?? null : db`icon`}, color = ${has('color') ? b.color ?? null : db`color`},
        manual_lat = ${has('latitude') ? b.latitude ?? null : db`manual_lat`}, manual_lon = ${has('longitude') ? b.longitude ?? null : db`manual_lon`},
        expected_interval_seconds = ${has('expectedIntervalSeconds') ? b.expectedIntervalSeconds ?? null : db`expected_interval_seconds`}
      WHERE device_key = ${deviceId} RETURNING device_key, name, description, icon, color, manual_lat, manual_lon, expected_interval_seconds`;
    if (!row) throw new HttpError(404, 'not_found');
    return { device: { deviceId: row.device_key, name: row.name, description: row.description, icon: row.icon, color: row.color, location: row.manual_lat === null ? null : { lat: row.manual_lat, lon: row.manual_lon }, expectedIntervalSeconds: row.expected_interval_seconds } };
  });
}
