/**
 * Measures archive generation on a larger dataset (ADR 0015): ingests N messages into a fresh
 * event, builds the archive, and samples the event worker's memory while it runs.
 *   docker compose run --rm test node scripts/measure-archive.ts 50000
 */
import { client, containerMemMiB, destroyAll, ingest, login, resourceNamesFor, uniq, waitFor, waitForState } from '../tests/helpers.ts';

const N = Number(process.argv[2] ?? 50000);
const c = client(await login('measure@example.test'));
await destroyAll(c);
const r = await c.post('/api/events', { name: 'Archive measurement', slug: uniq('meas'), startsAt: new Date(Date.now() + 2000), endsAt: new Date(Date.now() + 3600_000), preflightSeconds: 3600 });
const ev = await waitForState(c, r.body.event.id, ['preflight', 'active']);
await c.put(`/api/events/${ev.id}/schema`, { fields: [{ name: 'lat', type: 'number' }, { name: 'lon', type: 'number' }, { name: 'temp', type: 'number' }, { name: 'bat', type: 'number' }, { name: 'mode', type: 'string' }], mapping: { latitude: 'lat', longitude: 'lon', battery: 'bat' } });
const devices = Array.from({ length: 10 }, (_, i) => `m${i}`);
const tok: Record<string, string> = {};
for (const d of devices) tok[d] = (await c.post(`/api/events/${ev.id}/devices`, { deviceId: d })).body.device.token;
const t0 = new Date(ev.startsAt).getTime() - 3_500_000;
const per = Math.ceil(N / devices.length);
const tIngest = Date.now();
for (const [k, d] of devices.entries()) {
  for (let off = 0; off < per; off += 500) {
    const msgs = Array.from({ length: Math.min(500, per - off) }, (_, j) => { const i = off + j; return { message_id: `${d}-${i}`, timestamp: new Date(t0 + i * 300).toISOString(), lat: 10.3 + k * 0.001 + Math.sin(i / 50) * 0.001, lon: 123.9 + i * 1e-6, temp: 20 + Math.sin(i / 100) * 5, bat: 100 - i / per * 60, mode: i % 7 ? 'AUTO' : 'LOITER' }; });
    await ingest(ev.slug, tok[d], { messages: msgs });
  }
}
await waitFor(async () => (await c.get(`/api/events/${ev.id}/state`)).body.counts.pending === 0, 600_000, 1000, 'processing');
const ingestS = (Date.now() - tIngest) / 1000;
const names = await resourceNamesFor(ev.id);
const base = await containerMemMiB(names.worker);
const t1 = Date.now();
const a = (await c.post(`/api/events/${ev.id}/archives`, {})).body.archive;
let peak = base;
const done = await waitFor(async () => {
  peak = Math.max(peak, await containerMemMiB(names.worker));
  const x = (await c.get(`/api/events/${ev.id}/archives`)).body.archives.find((y: any) => y.id === a.id);
  return x.status === 'done' || x.status === 'failed' ? x : null;
}, 900_000, 500, 'archive');
console.log(JSON.stringify({ messages: per * devices.length, ingestSeconds: ingestS, archiveSeconds: (Date.now() - t1) / 1000, status: done.status, error: done.error, archiveMiB: Math.round(done.bytes / 1048576 * 10) / 10, workerMiBBefore: base, workerMiBPeak: peak }));
await destroyAll(c);
process.exit(0);
