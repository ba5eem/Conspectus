import type { Sql, TransactionSql } from 'postgres';
import { extractSemantics, type TelemetrySchema } from '#shared/telemetry.ts';
import { applyOutcome, compareNumber, conditionHolds, isDelayed, rulesFor } from './rules.ts';

type Tx = TransactionSql;
const schemaCache = new Map<number, TelemetrySchema>();

async function schemaFor(tx: Tx, version: number | null): Promise<TelemetrySchema | null> {
  if (version === null) return null;
  const hit = schemaCache.get(version);
  if (hit) return hit;
  const [row] = await tx`SELECT definition FROM schema_versions WHERE version = ${version}`;
  if (!row) return null;
  schemaCache.set(version, row.definition as TelemetrySchema);
  return row.definition as TelemetrySchema;
}

export function compare(op: string, v: number, t: number): boolean {
  switch (op) {
    case '>': return v > t;
    case '>=': return v >= t;
    case '<': return v < t;
    case '<=': return v <= t;
    default: return false;
  }
}

/** Returns the measured position (telemetry only, never the manual location) for the history columns. */
async function processRow(tx: Tx, row: any): Promise<{ lat: number | null; lon: number | null }> {
  const schema = await schemaFor(tx, row.schema_version);
  const payload = row.payload as Record<string, unknown>;
  const sem = extractSemantics(schema, payload);
  const measured = { lat: sem.latitude ?? null, lon: sem.longitude ?? null };
  if (measured.lat === null || measured.lon === null) { measured.lat = null; measured.lon = null; }
  const lat = sem.latitude ?? row.manual_lat ?? null;
  const lon = sem.longitude ?? row.manual_lon ?? null;

  const [st] = await tx`SELECT measured_at FROM device_state WHERE device_id = ${row.device_id}`;
  if (st && row.measured_at < st.measured_at) {
    // Out-of-order (late) message: stored and exported, but must not move the device backwards in time.
    await tx`UPDATE device_state SET message_count = message_count + 1, late_count = late_count + 1 WHERE device_id = ${row.device_id}`;
    return measured;
  }
  await tx`
    INSERT INTO device_state (device_id, measured_at, received_at, geom, values, message_count)
    VALUES (${row.device_id}, ${row.measured_at}, ${row.received_at},
      CASE WHEN ${lat}::float8 IS NULL THEN NULL ELSE ST_SetSRID(ST_MakePoint(${lon}::float8, ${lat}::float8), 4326) END,
      ${tx.json(payload as any)}, 1)
    ON CONFLICT (device_id) DO UPDATE SET
      measured_at = EXCLUDED.measured_at, received_at = EXCLUDED.received_at,
      geom = COALESCE(EXCLUDED.geom, device_state.geom), values = EXCLUDED.values,
      message_count = device_state.message_count + 1`;

  const delayed = isDelayed(row.measured_at, row.received_at, row.expected_interval_seconds);
  const inside = new Map<string, { inside: boolean; since: Date }>();
  if (lat !== null && lon !== null) {
    const fences = await tx`
      SELECT g.id, g.name, ST_Contains(g.geom, ST_SetSRID(ST_MakePoint(${lon}::float8, ${lat}::float8), 4326)) AS inside, m.inside AS prev, m.since
      FROM geofences g LEFT JOIN geofence_membership m ON m.geofence_id = g.id AND m.device_id = ${row.device_id}
      WHERE g.active`;
    for (const f of fences) {
      const changed = f.prev === null ? f.inside : f.prev !== f.inside;
      const since = changed || !f.since ? row.measured_at : f.since;
      inside.set(f.id, { inside: f.inside, since });
      if (changed) {
        const kind = f.inside ? 'geofence_enter' : 'geofence_exit';
        // Crossings are point events: open until acknowledged; from delayed data they are history only.
        await tx`INSERT INTO alerts (kind, device_id, geofence_id, measured_at, received_at, message, severity, historical, status, resolved_at, resolution)
          VALUES (${kind}, ${row.device_id}, ${f.id}, ${row.measured_at}, ${row.received_at}, ${`${row.device_key} ${f.inside ? 'entered' : 'exited'} ${f.name}`},
            'info', ${delayed}, ${delayed ? 'resolved' : 'open'}, ${delayed ? new Date() : null}, ${delayed ? 'historical' : null})`;
      }
      await tx`INSERT INTO geofence_membership (geofence_id, device_id, inside, measured_at, since)
        VALUES (${f.id}, ${row.device_id}, ${f.inside}, ${row.measured_at}, ${since})
        ON CONFLICT (geofence_id, device_id) DO UPDATE SET inside = EXCLUDED.inside, measured_at = EXCLUDED.measured_at, since = EXCLUDED.since`;
    }
  }

  for (const r of await rulesFor(tx, row.device_id)) {
    const v = r.field ? payload[r.field] : undefined;
    let outcome: { condition: boolean; message: string; value?: number | null; otherDeviceId?: string | null } | null = null;
    switch (r.kind) {
      case 'threshold':
        if (typeof v === 'number' && r.threshold !== null) {
          outcome = { condition: compareNumber(r.op, v, r.threshold), value: v, message: `${row.device_key}: ${r.field} = ${v} (${r.op} ${r.threshold}, rule "${r.name}")` };
        }
        break;
      case 'condition': {
        const holds = conditionHolds(r.op, v, r.value_text);
        if (holds !== null) outcome = { condition: holds, value: typeof v === 'number' ? v : null, message: `${row.device_key}: ${r.field} = ${JSON.stringify(v)} (${r.op}${r.value_text !== null ? ` ${r.value_text}` : ''}, rule "${r.name}")` };
        break;
      }
      case 'dwell': {
        if (!r.geofence_id || lat === null || lon === null) break;
        const m = inside.get(r.geofence_id);
        if (!m) break;
        const secs = (row.measured_at.getTime() - m.since.getTime()) / 1000;
        outcome = { condition: m.inside && secs >= (r.duration_seconds ?? 0), value: Math.round(secs), message: `${row.device_key} has been inside the zone for ${Math.round(secs)} s (rule "${r.name}", limit ${r.duration_seconds} s)` };
        break;
      }
      case 'proximity': {
        // Compares with other devices' latest positions, so delayed data is skipped (it would compare
        // an old position with current ones). Uses the geography GiST index, not all-pairs scans.
        if (delayed || lat === null || lon === null || !r.distance_m) break;
        const [near] = await tx`
          SELECT s.device_id, d.device_key, ST_Distance(s.geom::geography, ST_SetSRID(ST_MakePoint(${lon}::float8, ${lat}::float8), 4326)::geography) AS dist
          FROM device_state s JOIN devices d ON d.id = s.device_id
          WHERE s.device_id <> ${row.device_id} AND d.revoked_at IS NULL AND s.geom IS NOT NULL
            AND ST_DWithin(s.geom::geography, ST_SetSRID(ST_MakePoint(${lon}::float8, ${lat}::float8), 4326)::geography, ${r.distance_m})
            AND (${r.other_group_id}::uuid IS NULL OR EXISTS (SELECT 1 FROM device_group_members gm WHERE gm.group_id = ${r.other_group_id} AND gm.device_id = s.device_id))
          ORDER BY dist LIMIT 1`;
        outcome = near
          ? { condition: true, value: Math.round(near.dist * 10) / 10, otherDeviceId: near.device_id, message: `${row.device_key} is ${Math.round(near.dist)} m from ${near.device_key} (rule "${r.name}", within ${r.distance_m} m)` }
          : { condition: false, message: '' };
        break;
      }
    }
    if (outcome) await applyOutcome(tx, r, row.device_id, outcome, row.measured_at, row.received_at, delayed);
  }
  return measured;
}

/** Processes one batch of unprocessed raw telemetry. Returns number of rows handled. */
export async function processBatch(sql: Sql, limit = 200): Promise<number> {
  return sql.begin(async (tx) => {
    const rows = await tx`
      SELECT r.id, r.device_id, r.measured_at, r.received_at, r.schema_version, r.payload,
             d.device_key, d.manual_lat, d.manual_lon, d.expected_interval_seconds
      FROM telemetry_raw r JOIN devices d ON d.id = r.device_id
      WHERE r.processed_at IS NULL
      ORDER BY r.id LIMIT ${limit}
      FOR UPDATE OF r SKIP LOCKED`;
    if (rows.length === 0) return 0;
    const ordered = [...rows].sort((a, b) =>
      a.device_id === b.device_id ? a.measured_at.getTime() - b.measured_at.getTime() : a.device_id < b.device_id ? -1 : 1);
    const positions: { id: string; lat: number | null; lon: number | null }[] = [];
    for (const row of ordered) positions.push({ id: String(row.id), ...(await processRow(tx, row)) });
    await tx`UPDATE telemetry_raw r SET processed_at = now(), lat = p.lat, lon = p.lon
      FROM jsonb_to_recordset(${tx.json(positions as any)}) AS p(id bigint, lat float8, lon float8)
      WHERE r.id = p.id`;
    return rows.length;
  }) as Promise<number>;
}
