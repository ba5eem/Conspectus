import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { parquetReadObjects } from 'hyparquet';
import { client, destroyAll, dockerExec, ingest, login, resourceNamesFor, uniq, waitFor, waitForState, type Client, useInternalTier } from '../helpers.ts';

/** Complete event archive (ADR 0015, spec §17). */
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]));
}

describe('event archive', () => {
  let c: Client;
  let ev: any;
  let token: string;
  let archive: any;
  let dir: string;
  let zip: Buffer;
  const original = { zeta: 1, message_id: 'odd-order', timestamp: '', lat: 10.3, lon: 123.9, temp: 21.5, nested: { b: 2, a: 1 } };

  beforeAll(async () => {
    c = client(await login('archive@example.test'));
    await destroyAll(c);
    const r = await c.post('/api/events', { name: 'Archive test', slug: uniq('arc'), timezone: 'Europe/Berlin', startsAt: new Date(Date.now() + 2000), endsAt: new Date(Date.now() + 3600_000), preflightSeconds: 600 });
    ev = await waitForState(c, r.body.event.id, ['preflight', 'active']);
    await useInternalTier(ev.id); // dense test data (ADR 0034)
    await c.put(`/api/events/${ev.id}/schema`, {
      fields: [{ name: 'lat', type: 'number' }, { name: 'lon', type: 'number' }, { name: 'temp', type: 'number', unit: '°C', max: 60 }, { name: 'note', type: 'string' }],
      mapping: { latitude: 'lat', longitude: 'lon' },
    });
    token = (await c.post(`/api/events/${ev.id}/devices`, { deviceId: 'ar-1' })).body.device.token;
    await c.post(`/api/events/${ev.id}/devices`, { deviceId: 'ar-2' });
    await c.post(`/api/events/${ev.id}/geofences`, { name: 'Pier', coordinates: [[123.899, 10.299], [123.902, 10.299], [123.902, 10.302], [123.899, 10.302]] });
    await c.post(`/api/events/${ev.id}/rules`, { name: 'warm', field: 'temp', op: '>', threshold: 30 });
    const t0 = new Date(ev.startsAt).getTime() - 120_000; // preflight
    const msgs = Array.from({ length: 30 }, (_, i) => ({ message_id: `m-${i}`, timestamp: new Date(t0 + i * 2000).toISOString(), lat: 10.3 + i * 1e-4, lon: 123.9, temp: i === 10 ? 35 : 20, note: i % 2 ? 'ok, "quoted"' : 'line\nbreak' }));
    msgs.push({ message_id: 'no-pos', timestamp: new Date(t0 + 70_000).toISOString(), temp: 22 } as any);
    original.timestamp = new Date(t0 + 80_000).toISOString();
    expect((await ingest(ev.slug, token, { messages: [...msgs, original] })).body.accepted).toBe(32);
    expect((await ingest(ev.slug, token, { message_id: 'bad', timestamp: new Date().toISOString(), temp: 999 })).body.rejected).toBe(1);
    await c.post(`/api/events/${ev.id}/annotations`, { at: new Date(t0).toISOString(), text: 'Start of the run' });
    await waitFor(async () => (await c.get(`/api/events/${ev.id}/state`)).body.counts.pending === 0, 15_000, 200, 'processing');
  });
  afterAll(async () => { await destroyAll(c); });

  it('builds the archive in the event worker and downloads it intact', async () => {
    const r = await c.post(`/api/events/${ev.id}/archives`, { includeTest: true });
    expect(r.status).toBe(202);
    expect((await c.post(`/api/events/${ev.id}/archives`, {})).body.archive.id).toBe(r.body.archive.id); // one at a time
    archive = await waitFor(async () => {
      const a = (await c.get(`/api/events/${ev.id}/archives`)).body.archives.find((x: any) => x.id === r.body.archive.id);
      return a.status === 'done' || a.status === 'failed' ? a : null;
    }, 90_000, 500, 'archive');
    expect(archive.error).toBeNull();
    expect(archive.status).toBe('done');
    expect(new Date(archive.expiresAt).getTime() - Date.now()).toBeGreaterThan(23 * 3600_000);

    const res = await c.raw(`/api/events/${ev.id}/archives/${archive.id}.zip`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/zip');
    expect(res.headers.get('content-disposition')).toMatch(/attachment; filename=".+-archive-\d{4}-\d{2}-\d{2}\.zip"/);
    zip = Buffer.from(await res.arrayBuffer());
    expect(zip.length).toBe(archive.bytes);
    expect(Number(res.headers.get('content-length'))).toBe(archive.bytes);
    expect(sha(zip)).toBe(res.headers.get('x-checksum-sha256'));
    expect(sha(zip)).toBe(archive.sha256);

    dir = mkdtempSync(join(tmpdir(), 'arc-'));
    writeFileSync(join(dir, 'a.zip'), zip);
    execFileSync('unzip', ['-q', '-o', join(dir, 'a.zip'), '-d', join(dir, 'x')]);
  });

  it('has the documented layout and a manifest whose checksums match every file', () => {
    const root = join(dir, 'x');
    const files = walk(root).map((f) => relative(root, f)).sort();
    for (const f of ['README.md', 'manifest.json', 'report.pdf', 'event-config.json', 'telemetry-schema.json', 'schema-history.json', 'devices.csv', 'device-groups.json',
      'telemetry/raw-messages.jsonl', 'telemetry/telemetry.csv', 'telemetry/telemetry.parquet', 'telemetry/telemetry.xlsx', 'telemetry/locations.geojson',
      'geofences.geojson', 'alerts.json', 'annotations.json', 'analytics.json', 'charts/movement.svg', 'charts/availability.svg', 'charts/temp-trend.svg',
      'diagnostics/rejected-payloads.jsonl']) expect(files, f).toContain(f);
    const m = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));
    expect(m).toMatchObject({ format: 'conspectus-event-archive', formatVersion: 1, event: { slug: ev.slug, timezone: 'Europe/Berlin' } });
    expect(m.contents).toMatchObject({ telemetryMessages: 32, preflightTestMessages: 32, measuredPositions: 31, devices: 2, annotations: 1, geofences: 1, rejectedPayloadsRetained: 1 });
    expect(m.completeness.complete).toBe(true);
    expect(m.completeness.telemetryRowsExported).toEqual({ jsonl: 32, csv: 32, parquet: 32, xlsx: 32, geojsonPositions: 31 });
    expect(m.excluded.join(' ')).toMatch(/Device tokens/);
    expect(m.files.map((f: any) => f.path).sort()).toEqual(files.filter((f) => f !== 'manifest.json'));
    for (const f of m.files) {
      const b = readFileSync(join(root, f.path));
      expect(b.length, f.path).toBe(f.bytes);
      expect(sha(b), f.path).toBe(f.sha256);
    }
  });

  it('preserves original payloads and every message in each telemetry format', async () => {
    const root = join(dir, 'x');
    const jsonl = readFileSync(join(root, 'telemetry/raw-messages.jsonl'), 'utf8').trim().split('\n');
    expect(jsonl).toHaveLength(32);
    const line = jsonl.find((l) => l.includes('"odd-order"'))!;
    expect(line).toContain(`"payload":${JSON.stringify(original)}`); // key order and nesting exactly as sent
    expect(JSON.parse(line).envelope).toMatchObject({ event: ev.slug, device_id: 'ar-1', is_test: true });

    const csv = readFileSync(join(root, 'telemetry/telemetry.csv'), 'utf8');
    expect(csv.split('\r\n')[0] ?? csv.split('\n')[0]).toMatch(/^event,device_id,message_id,measured_at,received_at,schema_version,is_test,lat,lon,temp,note,extra_json/);
    expect(csv).toContain('"line\nbreak"');
    expect(csv).toContain('"ok, ""quoted"""');

    const pq = readFileSync(join(root, 'telemetry/telemetry.parquet'));
    const rows: any[] = await parquetReadObjects({ file: pq.buffer.slice(pq.byteOffset, pq.byteOffset + pq.length) as ArrayBuffer });
    expect(rows).toHaveLength(32);
    const odd = rows.find((r) => r.message_id === 'odd-order');
    expect(odd).toMatchObject({ device_id: 'ar-1', is_test: true, position_lat: 10.3, position_lon: 123.9, value_temp: 21.5, payload_json: JSON.stringify(original) });
    expect(new Date(odd.measured_at).toISOString()).toBe(original.timestamp);
    expect(rows.find((r) => r.message_id === 'no-pos')).toMatchObject({ position_lat: null, value_temp: 22 });

    execFileSync('unzip', ['-q', '-o', join(root, 'telemetry/telemetry.xlsx'), '-d', join(dir, 'xlsx')]);
    const sheet = readFileSync(join(dir, 'xlsx/xl/worksheets/sheet1.xml'), 'utf8');
    expect((sheet.match(/<row>/g) ?? []).length).toBe(33);
    expect(sheet).toContain('<c><v>21.5</v></c>');
    expect(readFileSync(join(dir, 'xlsx/xl/workbook.xml'), 'utf8')).toContain('name="Devices"');

    const geo = JSON.parse(readFileSync(join(root, 'telemetry/locations.geojson'), 'utf8'));
    expect(geo.features).toHaveLength(31);
    expect(geo.features[0].geometry).toEqual({ type: 'Point', coordinates: [123.9, 10.3] });
  });

  it('includes devices, schemas, geofences, alerts, annotations, analytics, report and diagnostics, never credentials', () => {
    const root = join(dir, 'x');
    expect(readFileSync(join(root, 'devices.csv'), 'utf8')).toMatch(/^device_id,name,description,manual_latitude/);
    expect(JSON.parse(readFileSync(join(root, 'schema-history.json'), 'utf8'))).toHaveLength(1);
    expect(JSON.parse(readFileSync(join(root, 'geofences.geojson'), 'utf8')).features[0].properties.name).toBe('Pier');
    const alerts = JSON.parse(readFileSync(join(root, 'alerts.json'), 'utf8'));
    expect(alerts.some((a: any) => a.kind === 'threshold' && a.rule === 'warm')).toBe(true);
    expect(JSON.parse(readFileSync(join(root, 'annotations.json'), 'utf8'))[0].text).toBe('Start of the run');
    expect(JSON.parse(readFileSync(join(root, 'analytics.json'), 'utf8'))).toMatchObject({ version: 1, overview: { messages: 32 } });
    expect(readFileSync(join(root, 'report.pdf')).subarray(0, 5).toString()).toBe('%PDF-');
    expect(readFileSync(join(root, 'diagnostics/rejected-payloads.jsonl'), 'utf8')).toMatch(/temp: 999 above maximum 60/);
    expect(JSON.parse(readFileSync(join(root, 'event-config.json'), 'utf8'))).toMatchObject({ slug: ev.slug, timezone: 'Europe/Berlin', preflightSeconds: 600 });
    const tokenHash = sha(Buffer.from(token));
    for (const f of walk(root)) {
      const text = readFileSync(f).toString('latin1');
      expect(text.includes(token), f).toBe(false);
      expect(text.includes(tokenHash), f).toBe(false);
      expect(/cxd_[A-Za-z0-9]{8}/.test(text), f).toBe(false);
    }
  });

  it('expires after its download window, can be deleted, and is owner-only', async () => {
    const other = client(await login('archive-other@example.test'));
    expect((await other.get(`/api/events/${ev.id}/archives`)).status).toBe(404);
    expect((await other.raw(`/api/events/${ev.id}/archives/${archive.id}.zip`)).status).toBe(404);
    expect((await c.get(`/api/events/${ev.id}/archives/${archive.id}/files`)).body.files.length).toBeGreaterThan(20);

    const names = await resourceNamesFor(ev.id);
    const psql = (q: string) => dockerExec(names.db, ['psql', '-U', 'event', '-d', 'event', '-tAc', q]);
    await psql(`UPDATE archives SET expires_at = now() - interval '1 minute' WHERE id = ${archive.id}`);
    expect((await c.raw(`/api/events/${ev.id}/archives/${archive.id}.zip`)).status).toBe(410);

    expect((await c.del(`/api/events/${ev.id}/archives/${archive.id}`)).status).toBe(200);
    expect((await c.raw(`/api/events/${ev.id}/archives/${archive.id}.zip`)).status).toBe(404);
    expect((await psql(`SELECT count(*) FROM archive_chunks WHERE archive_id = ${archive.id}`)).output.trim()).toMatch(/0$/);
    expect((await c.raw(`/api/events/${ev.id}/archives/abc.zip`)).status).toBe(404);
  });

  it('individual GeoJSON export streams measured positions', async () => {
    const res = await c.raw(`/api/events/${ev.id}/export.geojson`);
    expect(res.headers.get('content-type')).toMatch(/application\/geo\+json/);
    expect(((await res.json()) as any).features).toHaveLength(31);
    const jsonl = await (await c.raw(`/api/events/${ev.id}/export.jsonl`)).text();
    expect(jsonl).toContain(`"payload":${JSON.stringify(original)}`);
  });
});
