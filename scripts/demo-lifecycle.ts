/**
 * End-to-end lifecycle demo against the running stack (run inside the test container):
 *   docker compose run --rm test node scripts/demo-lifecycle.ts up
 *   docker compose run --rm test node scripts/demo-lifecycle.ts down <event-id>
 * "up" provisions an event, configures schema/devices/geofence/rule and ingests simulated
 * telemetry; "down" destroys it and prints the deletion receipt.
 */
import { runSimulation } from '../services/simulator/src/sim.ts';
import { API, client, login, resourceNamesFor, uniq, waitForState } from '../tests/helpers.ts';

const EMAIL = process.env.DEMO_EMAIL ?? 'demo@conspectus.test';
const CENTER = { lat: 10.3105, lon: 123.9784 };
const [phase, eventId] = process.argv.slice(2);
const c = client(await login(EMAIL));
const log = (m: string) => console.log(`[demo] ${m}`);

if (phase === 'up') {
  const slug = uniq('field-demo');
  const now = Date.now();
  const r = await c.post('/api/events', {
    name: 'Coastal drone survey (demo)', slug, timezone: 'Asia/Manila', description: 'Simulated drones and a stationary buoy',
    startsAt: new Date(now - 240_000), endsAt: new Date(now + 4 * 3600_000), preflightSeconds: 1800, mapCenter: { ...CENTER, zoom: 14 },
  });
  if (r.status !== 201) throw new Error(JSON.stringify(r.body));
  log(`created event ${slug} (${r.body.event.id}); state=${r.body.event.state}`);
  const ev = await waitForState(c, r.body.event.id, ['preflight', 'active']);
  log(`provisioned in ${ev.provisionMs} ms; state=${ev.state}`);
  const names = await resourceNamesFor(ev.id);
  log(`resources: ${JSON.stringify(names)}`);
  await c.put(`/api/events/${ev.id}/schema`, {
    fields: [
      { name: 'latitude', type: 'number', required: true, unit: '°' }, { name: 'longitude', type: 'number', required: true, unit: '°' },
      { name: 'altitude', type: 'number', unit: 'm' }, { name: 'battery', type: 'number', min: 0, max: 100, unit: '%' },
      { name: 'speed', type: 'number', unit: 'm/s' }, { name: 'temperature', type: 'number', unit: '°C', warningMax: 29 },
      { name: 'flight_mode', type: 'string', enum: ['AUTO', 'LOITER', 'MANUAL'] }, { name: 'armed', type: 'boolean' },
    ],
    mapping: { latitude: 'latitude', longitude: 'longitude', altitude: 'altitude', battery: 'battery', speed: 'speed' },
  });
  const csv = await c.post(`/api/events/${ev.id}/devices/csv`,
    'device_id,name,description,latitude,longitude\ndrone-001,Drone Alpha,,,\ndrone-002,Drone Bravo,,,\ndrone-003,Drone Charlie,,,\nbuoy-1,North buoy,stationary,10.3150,123.9830\n');
  const devices = csv.body.created.filter((d: any) => d.deviceId.startsWith('drone'));
  log(`registered ${csv.body.created.length} devices`);
  const d = 0.0025;
  await c.post(`/api/events/${ev.id}/geofences`, { name: 'Launch zone', coordinates: [[CENTER.lon - d, CENTER.lat - d], [CENTER.lon + d, CENTER.lat - d], [CENTER.lon + d, CENTER.lat + d], [CENTER.lon - d, CENTER.lat + d]] });
  await c.post(`/api/events/${ev.id}/rules`, { name: 'Hot payload', field: 'temperature', op: '>', threshold: 29 });
  const stats = await runSimulation({ apiUrl: API, slug, devices, center: CENTER, steps: 60, stepSeconds: 3, radiusMeters: 250, startTime: new Date(now - 200_000), seed: 3 });
  log(`simulator: ${JSON.stringify(stats)}`);
  const alerts = await c.get(`/api/events/${ev.id}/alerts`);
  log(`alerts raised: ${alerts.body.alerts.length}`);
  console.log(`EVENT_ID=${ev.id}`);
} else if (phase === 'down' && eventId) {
  const t0 = Date.now();
  const r = await c.post(`/api/events/${eventId}/destroy`, { confirmSlug: (await c.get(`/api/events/${eventId}`)).body.event.slug });
  if (r.status !== 202) throw new Error(JSON.stringify(r.body));
  const ev = await waitForState(c, eventId, ['destroyed'], 120_000);
  log(`destroyed in ${Date.now() - t0} ms (orchestrator teardown ${ev.teardownMs} ms)`);
  for (const s of ev.deletionReceipt.steps) log(`  ${s.verified ? '✓' : '✗'} ${s.step} — ${s.resource}`);
} else {
  console.log('usage: node scripts/demo-lifecycle.ts up | down <event-id>');
  process.exit(1);
}
process.exit(0);
