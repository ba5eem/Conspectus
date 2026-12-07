import type { Sql } from 'postgres';
import { LIVE_STATES } from '#shared/lifecycle.ts';
import { blueprintSchema, type Blueprint } from '#shared/templates.ts';
import { telemetrySchemaDef } from '#shared/telemetry.ts';
import type { Ctx } from './context.ts';

/** Default colours for groups created from a blueprint (validated categorical palette). */
const PALETTE = ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#008300', '#6250d6', '#e34948'];

/**
 * Applies a blueprint to an event database (ADR 0023): schema version, groups, geofences, rules.
 * Runs in one transaction; existing objects with the same names are left alone.
 */
export async function applyBlueprint(db: Sql, bp: Blueprint): Promise<void> {
  await db.begin(async (tx: any) => {
    if (bp.schema) {
      const def = telemetrySchemaDef.parse(bp.schema);
      const [cur] = await tx`SELECT definition FROM schema_versions ORDER BY version DESC LIMIT 1`;
      if (!cur || JSON.stringify(cur.definition) !== JSON.stringify(def)) await tx`INSERT INTO schema_versions (definition) VALUES (${tx.json(def as any)})`;
    }
    const groupIds = new Map<string, string>();
    for (const [i, g] of bp.groups.entries()) {
      const [row] = await tx`INSERT INTO device_groups (name, color, description) VALUES (${g.name}, ${g.color ?? PALETTE[i % PALETTE.length]}, ${g.description ?? ''})
        ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name RETURNING id`;
      groupIds.set(g.name, row.id);
    }
    for (const f of bp.geofences) {
      if ((await tx`SELECT 1 FROM geofences WHERE name = ${f.name}`).length) continue;
      await tx`INSERT INTO geofences (name, geom) VALUES (${f.name}, ST_SetSRID(ST_GeomFromGeoJSON(${JSON.stringify({ type: 'Polygon', coordinates: [f.ring, ...(f.holes ?? [])] })}), 4326))`;
    }
    for (const r of bp.rules) {
      if ((await tx`SELECT 1 FROM alert_rules WHERE name = ${r.name}`).length) continue;
      const gid = r.group ? groupIds.get(r.group) ?? (await tx`SELECT id FROM device_groups WHERE name = ${r.group}`)[0]?.id ?? null : null;
      await tx`INSERT INTO alert_rules (name, field, op, threshold, target_group_id) VALUES (${r.name}, ${r.field}, ${r.op}, ${r.threshold}, ${gid})`;
    }
  });
}

/** Reads an event's current setup as a blueprint (for "save as template"). */
export async function snapshotBlueprint(db: Sql, ev: any): Promise<Blueprint> {
  const [schema] = await db`SELECT definition FROM schema_versions ORDER BY version DESC LIMIT 1`;
  const groups = await db`SELECT name, color, description FROM device_groups ORDER BY name`;
  const fences = await db`SELECT name, ST_AsGeoJSON(geom)::json AS g FROM geofences WHERE active ORDER BY name`;
  const rules = await db`SELECT r.name, r.field, r.op, r.threshold, g.name AS grp FROM alert_rules r LEFT JOIN device_groups g ON g.id = r.target_group_id WHERE r.active AND r.target_device_id IS NULL ORDER BY r.created_at`;
  return blueprintSchema.parse({
    schema: schema?.definition ?? null,
    groups: groups.map((g: any) => ({ name: g.name, color: g.color, description: g.description })),
    geofences: fences.map((f: any) => ({ name: f.name, ring: f.g.coordinates[0], ...(f.g.coordinates.length > 1 ? { holes: f.g.coordinates.slice(1) } : {}) })),
    rules: rules.map((r: any) => ({ name: r.name, field: r.field, op: r.op, threshold: Number(r.threshold), ...(r.grp ? { group: r.grp } : {}) })),
    mapCenter: { lat: ev.map_center_lat, lon: ev.map_center_lon, zoom: ev.map_zoom },
    timezone: ev.timezone, expectedDevices: ev.expected_devices,
    preflightDays: Math.min(7, Math.round(ev.preflight_seconds / 86400)),
  });
}

/** Applies pending templates to newly provisioned events (one API process at a time). */
export function startTemplateApplier(ctx: Ctx, log: { warn: (o: object, m: string) => void }): () => void {
  let busy = false;
  const t = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      if (!(await ctx.redis.set('templates:applier-lock', '1', 'PX', 10_000, 'NX'))) return;
      const due = await ctx.sql`SELECT * FROM events WHERE template_blueprint IS NOT NULL AND template_applied_at IS NULL AND state = ANY(${LIVE_STATES as string[]}::text[]) LIMIT 10`;
      for (const ev of due) {
        try {
          await applyBlueprint(ctx.eventDbs.get(ev), blueprintSchema.parse(ev.template_blueprint));
          await ctx.sql`UPDATE events SET template_applied_at = now() WHERE id = ${ev.id}`;
          await ctx.sql`INSERT INTO audit_log (actor, action, event_id, detail) VALUES ('templates', 'event.template_applied', ${ev.id}, ${ctx.sql.json({ template: ev.template_name } as any)})`;
        } catch (e) {
          log.warn({ code: (e as any)?.code, event: ev.slug }, 'template apply failed (will retry)');
        }
      }
    } catch (e) {
      log.warn({ code: (e as any)?.code }, 'template applier failed');
    } finally {
      await ctx.redis.del('templates:applier-lock').catch(() => 0);
      busy = false;
    }
  }, Number(process.env.TEMPLATE_TICK_MS ?? 2000));
  t.unref();
  return () => clearInterval(t);
}
