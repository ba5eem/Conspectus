import type { Sql, TransactionSql } from 'postgres';
import { extractSemantics, type TelemetrySchema } from '#shared/telemetry.ts';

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

  if (lat !== null && lon !== null) {
    const fences = await tx`
      SELECT g.id, g.name, ST_Contains(g.geom, ST_SetSRID(ST_MakePoint(${lon}::float8, ${lat}::float8), 4326)) AS inside, m.inside AS prev
      FROM geofences g LEFT JOIN geofence_membership m ON m.geofence_id = g.id AND m.device_id = ${row.device_id}
      WHERE g.active`;
    for (const f of fences) {
      const changed = f.prev === null ? f.inside : f.prev !== f.inside;
      if (changed) {
        const kind = f.inside ? 'geofence_enter' : 'geofence_exit';
        await tx`INSERT INTO alerts (kind, device_id, geofence_id, measured_at, message)
          VALUES (${kind}, ${row.device_id}, ${f.id}, ${row.measured_at}, ${`${row.device_key} ${f.inside ? 'entered' : 'exited'} ${f.name}`})`;
      }
      await tx`INSERT INTO geofence_membership (geofence_id, device_id, inside, measured_at)
        VALUES (${f.id}, ${row.device_id}, ${f.inside}, ${row.measured_at})
        ON CONFLICT (geofence_id, device_id) DO UPDATE SET inside = EXCLUDED.inside, measured_at = EXCLUDED.measured_at`;
    }
  }

  const rules = await tx`
    SELECT r.id, r.name, r.field, r.op, r.threshold, s.firing AS prev
    FROM alert_rules r LEFT JOIN alert_rule_state s ON s.rule_id = r.id AND s.device_id = ${row.device_id}
    WHERE r.active
      AND (r.target_device_id IS NULL OR r.target_device_id = ${row.device_id})
      AND (r.target_group_id IS NULL OR EXISTS (SELECT 1 FROM device_group_members m WHERE m.group_id = r.target_group_id AND m.device_id = ${row.device_id}))`;
  for (const r of rules) {
    const v = payload[r.field];
    if (typeof v !== 'number') continue;
    const firing = compare(r.op, v, r.threshold);
    if (firing && !r.prev) {
      await tx`INSERT INTO alerts (kind, device_id, rule_id, measured_at, value, message)
        VALUES ('threshold', ${row.device_id}, ${r.id}, ${row.measured_at}, ${v},
          ${`${row.device_key}: ${r.field} = ${v} (${r.op} ${r.threshold}, rule "${r.name}")`})`;
    }
    await tx`INSERT INTO alert_rule_state (rule_id, device_id, firing, measured_at)
      VALUES (${r.id}, ${row.device_id}, ${firing}, ${row.measured_at})
      ON CONFLICT (rule_id, device_id) DO UPDATE SET firing = EXCLUDED.firing, measured_at = EXCLUDED.measured_at`;
  }
  return measured;
}

/** Processes one batch of unprocessed raw telemetry. Returns number of rows handled. */
export async function processBatch(sql: Sql, limit = 200): Promise<number> {
  return sql.begin(async (tx) => {
    const rows = await tx`
      SELECT r.id, r.device_id, r.measured_at, r.received_at, r.schema_version, r.payload,
             d.device_key, d.manual_lat, d.manual_lon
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
