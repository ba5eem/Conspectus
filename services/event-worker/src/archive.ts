import { createHash } from 'node:crypto';
import { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Sql } from 'postgres';
import yazl from 'yazl';
import { ByteWriter, ParquetWriter, schemaFromColumnData } from 'hyparquet-writer';
import { csvRow } from '#shared/csv.ts';
import { csvHeader, csvLine, jsonlLine } from '#shared/exportrows.ts';
import { PRINT_THEME, hbars, histogram, lineChart, trackPlot } from '#shared/charts.ts';
import type { AnalyticsResult } from '#shared/analytics.ts';
import { computeAnalytics } from './analytics.ts';
import { renderReport, trackPointsPerDevice, type ReportParams } from './report.ts';

/**
 * Complete event archive (ADR 0015, spec §17). Built by this event's worker on its own small
 * connection pool, in one REPEATABLE READ snapshot, streamed file by file into a zip that is
 * written to the event DB in 1 MiB chunks. Nothing is held whole in memory and nothing touches the
 * host filesystem. Every file gets a SHA-256 in manifest.json. Credentials are never exported.
 */
export interface ArchiveParams extends ReportParams {
  event: ReportParams['event'] & {
    id: string; preflightSeconds: number; postEventSeconds: number; expiresAt: string; createdAt: string;
    expectedDevices: number | null; mapCenter: { lat: number; lon: number; zoom: number };
  };
}

export const CHUNK_BYTES = 1024 * 1024;
export const ARCHIVE_TTL_HOURS = 24;
/**
 * Archive size limit, from measurement (S27 follow-up, ADR 0035): a complete free-tier event (2.59 M readings,
 * 1.72 GB database) produced a 217 MiB archive, about 12.6% of the database. An event that fills its 4 GiB storage
 * quota would need ~520 MiB at that ratio; 768 MiB leaves ~1.5× for less compressible payloads.
 */
const MAX_BYTES = Number(process.env.ARCHIVE_MAX_MB ?? 768) * 1024 * 1024;
const KEEP_DONE = 2;
const BATCH = 2000;

interface FileEntry { path: string; mediaType: string; description: string; bytes: number; sha256: string; rows?: number; notes?: string[] }

class QuotaError extends Error {}

/** Writable that stores the zip in archive_chunks, hashing the whole archive. */
function chunkSink(store: Sql, archiveId: number) {
  let buf: Buffer[] = [];
  let size = 0;
  let total = 0;
  let seq = 0;
  const hash = createHash('sha256');
  const flush = async () => {
    if (!size) return;
    const data = Buffer.concat(buf, size);
    buf = [];
    size = 0;
    await store`INSERT INTO archive_chunks (archive_id, seq, data) VALUES (${archiveId}, ${seq++}, ${data})`;
  };
  const sink = new Writable({
    write(chunk: Buffer, _enc, cb) {
      total += chunk.length;
      if (total > MAX_BYTES) return cb(new QuotaError(`archive exceeds the ${Math.round(MAX_BYTES / 1048576)} MiB limit`));
      hash.update(chunk);
      buf.push(chunk);
      size += chunk.length;
      if (size >= CHUNK_BYTES) flush().then(() => cb(), cb); else cb();
    },
    final(cb) { flush().then(() => cb(), cb); },
  });
  return { sink, result: () => ({ bytes: total, sha256: hash.digest('hex'), chunks: seq }) };
}

/** pool: progress and zip chunks (light). heavy: one connection for analytics, the report and the snapshot reads. */
export async function buildArchive(pool: Sql, archiveId: number, params: ArchiveParams, heavy: Sql = pool): Promise<{ bytes: number; sha256: string; files: FileEntry[] }> {
  const ev = params.event;
  const progress = (p: string) => pool`UPDATE archives SET progress = ${p} WHERE id = ${archiveId}`.catch(() => {});

  // Derived documents first (each uses its own snapshot; their generation time is recorded).
  await progress('computing analytics');
  let t = Date.now();
  const analytics: AnalyticsResult = await computeAnalytics(heavy, params);
  console.log(`archive ${archiveId}: analytics in ${((Date.now() - t) / 1000).toFixed(1)} s`);
  await progress('rendering report');
  t = Date.now();
  const report = await renderReport(heavy, params, analytics);
  console.log(`archive ${archiveId}: report in ${((Date.now() - t) / 1000).toFixed(1)} s`);

  const files: FileEntry[] = [];
  const { sink, result } = chunkSink(pool, archiveId);
  const zip = new yazl.ZipFile();
  const mtime = new Date();

  /** Adds a lazily produced file; size, rows and SHA-256 are recorded as yazl reads it. */
  const add = (path: string, mediaType: string, description: string, produce: () => AsyncIterable<string | Buffer>, opts: { compress?: boolean; rows?: () => number | undefined; notes?: () => string[] } = {}) => {
    const entry: FileEntry = { path, mediaType, description, bytes: 0, sha256: '' };
    const gen = async function* () {
      await progress(`writing ${path}`);
      const started = Date.now();
      const h = createHash('sha256');
      for await (const part of produce()) {
        const b = typeof part === 'string' ? Buffer.from(part, 'utf8') : part;
        if (!b.length) continue;
        h.update(b);
        entry.bytes += b.length;
        yield b;
      }
      entry.sha256 = h.digest('hex');
      const r = opts.rows?.();
      if (r !== undefined) entry.rows = r;
      const n = opts.notes?.();
      if (n?.length) entry.notes = n;
      files.push(entry);
      if (Date.now() - started > 1000) console.log(`archive ${archiveId}: ${path} ${(entry.bytes / 1048576).toFixed(1)} MiB in ${((Date.now() - started) / 1000).toFixed(1)} s`);
    };
    zip.addReadStream(Readable.from(gen()), path, { mtime, compress: opts.compress ?? true });
  };
  const once = (s: string | Buffer) => async function* () { yield s; };

  await heavy.begin('ISOLATION LEVEL REPEATABLE READ READ ONLY', async (tx: any) => {
    await tx.unsafe(`SET LOCAL statement_timeout = '300s'`);
    const [counts] = await tx`SELECT (SELECT count(*)::int FROM telemetry_raw) AS messages, (SELECT count(*)::int FROM telemetry_raw WHERE lat IS NOT NULL) AS positions,
      (SELECT count(*)::int FROM telemetry_raw WHERE is_test) AS test_messages, (SELECT count(*)::int FROM telemetry_raw WHERE payload_text IS NULL) AS no_original,
      (SELECT count(*)::int FROM telemetry_rejected) AS rejected, (SELECT count(*)::int FROM devices) AS devices, (SELECT count(*)::int FROM alerts) AS alerts,
      (SELECT count(*)::int FROM annotations) AS annotations, (SELECT count(*)::int FROM geofences) AS geofences, now() AS snapshot_at`;
    const schemas = await tx`SELECT version, definition, created_at FROM schema_versions ORDER BY version`;
    const latest = schemas[schemas.length - 1] ?? null;
    const fieldDefs: { name: string; type: string }[] = latest?.definition.fields ?? [];
    const fields = fieldDefs.map((f) => f.name);
    const numeric = fieldDefs.filter((f) => f.type === 'number' || f.type === 'integer').map((f) => f.name);
    // Ordered reads straight from (measured_at, id) with no sort (event migration 0014). Joining devices hid the
    // index order from the planner, so device keys are mapped here; sorting is switched off only around these reads.
    const keyOf = new Map((await tx`SELECT id, device_key FROM devices`).map((d: any) => [d.id, d.device_key]));
    async function* ordered(query: () => any): AsyncGenerator<any[]> {
      await tx`SET LOCAL enable_sort = off`;
      try {
        for await (const rows of query().cursor(BATCH)) { for (const r of rows) r.device_key = keyOf.get(r.device_id); yield rows; }
      } finally { await tx`SET LOCAL enable_sort = on`; }
    }
    const rawCursor = () => ordered(() => tx`
      SELECT r.device_id, r.message_id, r.measured_at, r.received_at, r.schema_version, r.is_test, r.payload, r.payload_text, r.lat, r.lon
      FROM telemetry_raw r ORDER BY r.measured_at, r.id`);
    const json = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`;

    add('README.md', 'text/markdown', 'What is in this archive and how to read it.', once(readme(params, counts, latest?.version ?? null)));
    add('event-config.json', 'application/json', 'Event configuration (no credentials).', once(json({
      id: ev.id, name: ev.name, slug: ev.slug, description: ev.description, timezone: ev.timezone, state: ev.state,
      preflightStartsAt: ev.provisionAt, startsAt: ev.startsAt, endsAt: ev.endsAt, expiresAt: ev.expiresAt, createdAt: ev.createdAt,
      preflightSeconds: ev.preflightSeconds, postEventSeconds: ev.postEventSeconds, expectedDevices: ev.expectedDevices, mapCenter: ev.mapCenter,
    })));
    add('telemetry-schema.json', 'application/json', 'Latest telemetry schema (fields and semantic mapping).', once(json(latest ? { version: latest.version, createdAt: latest.created_at, ...latest.definition } : null)));
    add('schema-history.json', 'application/json', 'Every schema version, oldest first; each message records the version it was validated against.', once(json(schemas.map((s: any) => ({ version: s.version, createdAt: s.created_at, definition: s.definition })))));

    let deviceRows = 0;
    add('devices.csv', 'text/csv', 'Registered devices with message counts. Device tokens are never exported.', async function* () {
      yield csvRow(['device_id', 'name', 'description', 'manual_latitude', 'manual_longitude', 'registered_at', 'revoked_at', 'messages', 'first_measured_at', 'last_measured_at', 'groups', 'simulated']);
      const rows = await tx`
        SELECT d.device_key, d.name, d.description, d.manual_lat, d.manual_lon, d.created_at, d.revoked_at, d.simulated,
               count(r.id)::int AS n, min(r.measured_at) AS first, max(r.measured_at) AS last,
               (SELECT string_agg(g.name, ';' ORDER BY g.name) FROM device_group_members m JOIN device_groups g ON g.id = m.group_id WHERE m.device_id = d.id) AS groups
        FROM devices d LEFT JOIN telemetry_raw r ON r.device_id = d.id GROUP BY d.id ORDER BY d.device_key`;
      for (const r of rows) { deviceRows++; yield csvRow([r.device_key, r.name, r.description, r.manual_lat, r.manual_lon, r.created_at, r.revoked_at, r.n, r.first, r.last, r.groups ?? '', r.simulated ? 'true' : 'false']); }
    }, { rows: () => deviceRows });
    add('device-groups.json', 'application/json', 'Device groups with their member device IDs.', async function* () {
      const groups = await tx`
        SELECT g.name, g.color, g.description, g.created_at, coalesce(array_agg(d.device_key ORDER BY d.device_key) FILTER (WHERE d.id IS NOT NULL), '{}') AS devices
        FROM device_groups g LEFT JOIN device_group_members m ON m.group_id = g.id LEFT JOIN devices d ON d.id = m.device_id GROUP BY g.id ORDER BY g.name`;
      yield json({ groups: groups.map((g: any) => ({ name: g.name, color: g.color, description: g.description, created_at: g.created_at, devices: g.devices })) });
    });

    let jsonlRows = 0;
    add('telemetry/raw-messages.jsonl', 'application/x-ndjson', 'Every accepted message (including preflight test data, flagged is_test): metadata envelope plus the payload exactly as received.', async function* () {
      for await (const rows of rawCursor()) { jsonlRows += rows.length; yield rows.map((r: any) => jsonlLine(ev.slug, r)).join(''); }
    }, { rows: () => jsonlRows, notes: () => counts.no_original ? [`${counts.no_original} message(s) were stored before original-text capture existed; their payload is the normalized JSON (same fields and values, key order may differ).`] : [] });

    let csvRows = 0;
    add('telemetry/telemetry.csv', 'text/csv', 'Every accepted message, one row each: envelope columns, one column per schema field, other payload fields in extra_json.', async function* () {
      yield csvHeader(fields);
      for await (const rows of rawCursor()) { csvRows += rows.length; yield rows.map((r: any) => csvLine(ev.slug, fields, r)).join(''); }
    }, { rows: () => csvRows });

    let pqRows = 0;
    add('telemetry/telemetry.parquet', 'application/vnd.apache.parquet', 'Every accepted message as a typed Parquet table: envelope, measured position, numeric schema fields (value_<field>) and the original payload JSON.', async function* () {
      const bw = new ByteWriter();
      const pending: Buffer[] = [];
      const take = () => { if (bw.index) { pending.push(Buffer.from(new Uint8Array(bw.buffer, 0, bw.index))); bw.index = 0; } };
      (bw as any).flush = () => { take(); };
      bw.finish = () => { take(); };
      const columns = (rows: any[]) => [
        { name: 'device_id', type: 'STRING' as const, nullable: false, data: rows.map((r) => r.device_key) },
        { name: 'message_id', type: 'STRING' as const, nullable: false, data: rows.map((r) => r.message_id) },
        { name: 'measured_at', type: 'TIMESTAMP' as const, nullable: false, data: rows.map((r) => new Date(r.measured_at)) },
        { name: 'received_at', type: 'TIMESTAMP' as const, nullable: false, data: rows.map((r) => new Date(r.received_at)) },
        { name: 'schema_version', type: 'INT32' as const, data: rows.map((r) => r.schema_version) },
        { name: 'is_test', type: 'BOOLEAN' as const, nullable: false, data: rows.map((r) => r.is_test) },
        { name: 'position_lat', type: 'DOUBLE' as const, data: rows.map((r) => r.lat) },
        { name: 'position_lon', type: 'DOUBLE' as const, data: rows.map((r) => r.lon) },
        ...numeric.map((f) => ({ name: `value_${f}`, type: 'DOUBLE' as const, data: rows.map((r) => (typeof r.payload?.[f] === 'number' ? r.payload[f] : null)) })),
        { name: 'payload_json', type: 'STRING' as const, nullable: false, data: rows.map((r) => r.payload_text ?? JSON.stringify(r.payload)) },
      ];
      const pw = new ParquetWriter({ writer: bw as any, schema: schemaFromColumnData({ columnData: columns([]) as any }), createdBy: 'Conspectus' });
      for (const b of pending.splice(0)) yield b;
      for await (const rows of rawCursor()) {
        await pw.write({ columnData: columns(rows) as any, rowGroupSize: rows.length });
        pqRows += rows.length;
        for (const b of pending.splice(0)) yield b;
      }
      pw.finish();
      for (const b of pending.splice(0)) yield b;
    }, { rows: () => pqRows });

    let geoRows = 0;
    add('telemetry/locations.geojson', 'application/geo+json', 'Every measured position as a GeoJSON Point (WGS 84 longitude, latitude).', async function* () {
      yield '{"type":"FeatureCollection","features":[\n';
      let first = true;
      const cur = ordered(() => tx`SELECT r.device_id, r.message_id, r.measured_at, r.is_test, r.lat, r.lon FROM telemetry_raw r WHERE r.lat IS NOT NULL ORDER BY r.measured_at, r.id`);
      for await (const rows of cur) {
        let s = '';
        for (const r of rows) {
          s += `${first ? '' : ',\n'}${JSON.stringify({ type: 'Feature', geometry: { type: 'Point', coordinates: [r.lon, r.lat] }, properties: { device_id: r.device_key, message_id: r.message_id, measured_at: new Date(r.measured_at).toISOString(), is_test: r.is_test } })}`;
          first = false;
          geoRows++;
        }
        yield s;
      }
      yield '\n]}\n';
    }, { rows: () => geoRows });

    add('geofences.geojson', 'application/geo+json', 'Geofences as GeoJSON polygons.', async function* () {
      const rows = await tx`SELECT name, active, created_at, ST_AsGeoJSON(geom)::json AS g FROM geofences ORDER BY name`;
      yield json({ type: 'FeatureCollection', features: rows.map((r: any) => ({ type: 'Feature', geometry: r.g, properties: { name: r.name, active: r.active, created_at: r.created_at } })) });
    }, { rows: () => counts.geofences });
    add('alerts.json', 'application/json', 'Every geofence and threshold alert, by measurement time.', async function* () {
      yield '[\n';
      let first = true;
      const cur = tx`SELECT a.id, a.kind, d.device_key, g.name AS geofence, r.name AS rule, a.measured_at, a.value, a.message, a.created_at
        FROM alerts a JOIN devices d ON d.id = a.device_id LEFT JOIN geofences g ON g.id = a.geofence_id LEFT JOIN alert_rules r ON r.id = a.rule_id
        ORDER BY a.measured_at, a.id`.cursor(BATCH);
      for await (const rows of cur) {
        yield rows.map((a: any) => `${first ? (first = false, '') : ',\n'}${JSON.stringify({ id: Number(a.id), kind: a.kind, device_id: a.device_key, geofence: a.geofence, rule: a.rule, measured_at: a.measured_at, value: a.value, message: a.message, created_at: a.created_at })}`).join('');
      }
      yield '\n]\n';
    }, { rows: () => counts.alerts });
    add('annotations.json', 'application/json', 'Research annotations.', async function* () {
      const rows = await tx`SELECT n.at, n.text, d.device_key, n.created_by, n.created_at FROM annotations n LEFT JOIN devices d ON d.id = n.device_id ORDER BY n.at, n.id`;
      yield json(rows.map((n: any) => ({ at: n.at, text: n.text, device_id: n.device_key ?? null, created_by: n.created_by, created_at: n.created_at })));
    }, { rows: () => counts.annotations });
    add('analytics.json', 'application/json', `Analytics computed for this archive (${params.includeTest ? 'including' : 'excluding'} preflight test data), with methods and limitations.`, once(json(analytics)));
    add('report.pdf', 'application/pdf', 'PDF research report generated for this archive.', once(report.pdf), { compress: false });

    // Charts as standalone SVG (same as in the report).
    const svgOut = (s: string) => once(`<?xml version="1.0" encoding="UTF-8"?>\n${s}\n`);
    add('charts/availability.svg', 'image/svg+xml', 'Availability by device.', svgOut(hbars({ theme: PRINT_THEME, label: 'Availability', max: 1, items: analytics.devices.map((d) => ({ label: d.deviceId, value: d.availability ?? 0, display: d.availability === null ? '-' : `${(d.availability * 100).toFixed(1)} %` })) })));
    add('charts/alerts-over-time.svg', 'image/svg+xml', 'Alerts per time bucket.', svgOut(lineChart({ theme: PRINT_THEME, timeZone: ev.timezone, label: 'Alerts over time', zeroBased: true, emptyText: 'No alerts', points: analytics.alerts.timeline.map((x) => ({ t: new Date(x.t).getTime(), v: x.count })) })));
    for (const f of analytics.schema.numericFields) {
      const fr = analytics.fields[f.name];
      if (!fr?.overall.n) continue;
      add(`charts/${f.name}-trend.svg`, 'image/svg+xml', `${f.label}: mean per time bucket.`, svgOut(lineChart({ theme: PRINT_THEME, timeZone: ev.timezone, label: `${f.name} trend`, unit: f.unit, points: fr.trend.map((x) => ({ t: new Date(x.t).getTime(), v: x.mean, n: x.n })) })));
      add(`charts/${f.name}-histogram.svg`, 'image/svg+xml', `${f.label}: distribution.`, svgOut(histogram({ theme: PRINT_THEME, label: `${f.name} distribution`, unit: f.unit, bins: fr.histogram })));
    }
    add('charts/movement.svg', 'image/svg+xml', 'Measured tracks and geofences (no basemap; evenly sampled like the report figure).', async function* () {
      const per = trackPointsPerDevice(counts.devices);
      const tracks = await tx`
        WITH pts AS (SELECT d.device_key, r.measured_at, r.lat, r.lon, row_number() OVER (PARTITION BY r.device_id ORDER BY r.measured_at, r.id) AS rn, count(*) OVER (PARTITION BY r.device_id) AS n
                     FROM telemetry_raw r JOIN devices d ON d.id = r.device_id WHERE r.lat IS NOT NULL)
        SELECT device_key, json_agg(json_build_array(lat, lon) ORDER BY measured_at) AS points FROM pts
        WHERE n <= ${per} OR rn = 1 OR rn = n OR rn % ceil(n::numeric / ${per})::int = 0 GROUP BY device_key ORDER BY device_key`;
      const fences = await tx`SELECT name, ST_AsGeoJSON(geom)::json AS g FROM geofences ORDER BY name`;
      yield `<?xml version="1.0" encoding="UTF-8"?>\n${trackPlot({ theme: PRINT_THEME, label: 'Movement', tracks: tracks.map((t: any) => ({ deviceId: t.device_key, points: t.points })), fences: fences.map((f: any) => ({ name: f.name, ring: f.g.coordinates?.[0] ?? [] })) })}\n`;
    });

    let rejRows = 0;
    add('diagnostics/rejected-payloads.jsonl', 'application/x-ndjson', 'Rejected payloads and validation errors, kept separately from accepted data. Bounded diagnostic store (latest 1000).', async function* () {
      const cur = tx`SELECT t.received_at, d.device_key, t.errors, t.payload FROM telemetry_rejected t LEFT JOIN devices d ON d.id = t.device_id ORDER BY t.id`.cursor(BATCH);
      for await (const rows of cur) { rejRows += rows.length; yield rows.map((r: any) => `${JSON.stringify({ received_at: r.received_at, device_id: r.device_key ?? null, errors: r.errors, payload: r.payload })}\n`).join(''); }
    }, { rows: () => rejRows });

    // Last: the manifest, produced after every other entry has been read and hashed.
    add('manifest.json', 'application/json', 'This manifest.', async function* () {
      const complete = jsonlRows === counts.messages && csvRows === counts.messages && pqRows === counts.messages && geoRows === counts.positions;
      yield json({
        format: 'conspectus-event-archive', formatVersion: 1, generatedAt: new Date().toISOString(), snapshotAt: counts.snapshot_at,
        generator: 'Conspectus event worker',
        event: { id: ev.id, slug: ev.slug, name: ev.name, timezone: ev.timezone, state: ev.state },
        contents: {
          telemetryMessages: counts.messages, preflightTestMessages: counts.test_messages, measuredPositions: counts.positions, devices: counts.devices,
          alerts: counts.alerts, annotations: counts.annotations, geofences: counts.geofences, rejectedPayloadsRetained: counts.rejected,
        },
        completeness: {
          complete,
          telemetryRowsExported: { jsonl: jsonlRows, csv: csvRows, parquet: pqRows, geojsonPositions: geoRows },
          notes: [
            'All files except analytics.json and report.pdf come from one consistent database snapshot (snapshotAt); analytics and the report were computed just before it.',
            `Analytics and report ${params.includeTest ? 'include' : 'exclude'} preflight test data; the telemetry files always contain everything, flagged by is_test.`,
            'Rejected payloads are a bounded diagnostic store (latest 1000) and are kept separately under diagnostics/.',
            'Duplicate deliveries of the same message_id were acknowledged but not stored again.',
          ],
        },
        excluded: ['Device tokens and token hashes', 'Database credentials and encryption keys', 'Account sessions and login codes', 'Server logs'],
        files: files.map((f) => ({ path: f.path, mediaType: f.mediaType, bytes: f.bytes, sha256: f.sha256, ...(f.rows !== undefined ? { rows: f.rows } : {}), description: f.description, ...(f.notes ? { notes: f.notes } : {}) })),
        checksums: 'SHA-256 of each file as stored in this zip (uncompressed). Verify with: sha256sum <file>',
      });
    });

    zip.end();
    await pipeline(zip.outputStream as unknown as Readable, sink);
  });
  const r = result();
  return { bytes: r.bytes, sha256: r.sha256, files };
}

function readme(p: ArchiveParams, counts: any, schemaVersion: number | null): string {
  const ev = p.event;
  return `# ${ev.name}: Conspectus event archive

Event \`${ev.slug}\` (${ev.timezone}). Event window ${ev.startsAt} to ${ev.endsAt} (preflight from ${ev.provisionAt}).
Exported ${new Date().toISOString()}. ${counts.messages} accepted telemetry messages (${counts.test_messages} preflight test messages, flagged \`is_test\`), ${counts.positions} measured positions, ${counts.devices} devices.

This archive is yours: every accepted message is included in open formats, independent of Conspectus.
\`manifest.json\` lists every file with its size, row count and SHA-256 checksum, plus completeness notes.

## Files

| Path | Contents |
|---|---|
| \`telemetry/raw-messages.jsonl\` | One JSON object per line: \`envelope\` (event, device_id, message_id, measured_at, received_at, schema_version, is_test) and \`payload\` exactly as the device sent it. |
| \`telemetry/telemetry.csv\` | One row per message: envelope columns, one column per schema field (latest schema v${schemaVersion ?? '-'}), other payload fields as JSON in \`extra_json\`. UTF-8, RFC 4180. |
| \`telemetry/telemetry.parquet\` | Typed columns: device_id, message_id, measured_at and received_at (UTC timestamps), schema_version, is_test, position_lat/position_lon (measured, from the schema mapping), \`value_<field>\` for each numeric schema field, and \`payload_json\` (original payload). Snappy-compressed. |
| \`telemetry/locations.geojson\` | Every measured position as a GeoJSON Point (WGS 84, [longitude, latitude]). |
| \`devices.csv\` | Registered devices, manual locations, revocation, message counts, and whether a device was simulated by the platform (\`simulated\`). No credentials. |
| \`device-groups.json\` | Device groups and their member devices. |
| \`geofences.geojson\` | Geofence polygons. |
| \`alerts.json\` | Geofence enter/exit and threshold alerts. |
| \`annotations.json\` | Research annotations. |
| \`event-config.json\`, \`telemetry-schema.json\`, \`schema-history.json\` | Event settings and every telemetry schema version. |
| \`analytics.json\` | Statistics with their methods and limitations (see \`methods\` and \`limitations\`). |
| \`report.pdf\` | The PDF research report. |
| \`charts/\` | The report's charts as SVG. |
| \`diagnostics/rejected-payloads.jsonl\` | Rejected payloads with validation errors (bounded diagnostic store, kept apart from accepted data). |

## Notes

- Times are UTC (ISO 8601) in data files; the report uses the event time zone.
- \`measured_at\` is the device's timestamp; \`received_at\` is when Conspectus stored the message.
- Positions are only those measured by devices (no interpolation); a device's manually set location is in devices.csv, not in the telemetry files.
- No AI or generative models were used to produce any file in this archive.
`;
}

/** Claims one pending archive job (called by the main loop; the build runs on its own pool). */
export async function claimArchive(pool: Sql): Promise<{ id: number; params: ArchiveParams } | null> {
  const [job] = await pool`
    UPDATE archives SET status = 'running', started_at = now(), progress = 'starting'
    WHERE id = (SELECT id FROM archives WHERE status = 'pending' ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED)
    RETURNING id, params`;
  return job ? { id: Number(job.id), params: job.params as ArchiveParams } : null;
}

export async function runArchive(pool: Sql, heavy: Sql, job: { id: number; params: ArchiveParams }): Promise<void> {
  try {
    const r = await buildArchive(pool, job.id, job.params, heavy);
    await pool`UPDATE archives SET status = 'done', finished_at = now(), expires_at = now() + ${`${ARCHIVE_TTL_HOURS} hours`}::interval,
      progress = null, bytes = ${r.bytes}, sha256 = ${r.sha256}, files = ${pool.json(r.files as any)} WHERE id = ${job.id}`;
    // Keep only the newest few finished archives.
    const old = await pool`SELECT id FROM archives WHERE status = 'done' ORDER BY id DESC OFFSET ${KEEP_DONE}`;
    for (const o of old) await expireArchive(pool, Number(o.id), 'replaced by a newer archive');
  } catch (err) {
    await pool`DELETE FROM archive_chunks WHERE archive_id = ${job.id}`.catch(() => {});
    const msg = err instanceof QuotaError ? err.message : (err as any)?.code === '57014' ? 'archive queries exceeded their time limit' : `archive failed: ${(err as Error).message}`.slice(0, 500);
    await pool`UPDATE archives SET status = 'failed', finished_at = now(), progress = null, error = ${msg} WHERE id = ${job.id}`.catch(() => {});
  }
}

async function expireArchive(pool: Sql, id: number, why: string): Promise<void> {
  await pool`DELETE FROM archive_chunks WHERE archive_id = ${id}`;
  await pool`UPDATE archives SET status = 'expired', error = ${why} WHERE id = ${id}`;
}

/** Expires archives past their download window, and fails jobs a restart interrupted. */
export async function archiveHousekeeping(pool: Sql, startup = false): Promise<void> {
  if (startup) {
    const stuck = await pool`UPDATE archives SET status = 'failed', finished_at = now(), progress = null, error = 'interrupted by a worker restart; request again' WHERE status = 'running' RETURNING id`;
    for (const s of stuck) await pool`DELETE FROM archive_chunks WHERE archive_id = ${s.id}`;
  }
  const due = await pool`SELECT id FROM archives WHERE status = 'done' AND expires_at < now()`;
  for (const d of due) await expireArchive(pool, Number(d.id), 'download window ended');
}
