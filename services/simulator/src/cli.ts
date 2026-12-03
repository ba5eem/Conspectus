import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { runSimulation, type SimDevice } from './sim.ts';

const { values } = parseArgs({
  options: {
    api: { type: 'string', default: process.env.API_URL ?? 'http://api:3000' },
    event: { type: 'string' },
    device: { type: 'string', multiple: true },
    devices: { type: 'string' },
    lat: { type: 'string', default: '10.3105' },
    lon: { type: 'string', default: '123.9784' },
    steps: { type: 'string', default: '60' },
    interval: { type: 'string', default: '1000' },
    'step-seconds': { type: 'string', default: '10' },
    'live': { type: 'boolean', default: false },
    protocol: { type: 'string', default: 'http' },
    mqtt: { type: 'string', default: process.env.MQTT_URL ?? 'mqtt://api:1883' },
    ws: { type: 'string' },
    scenario: { type: 'string' },
    seed: { type: 'string', default: '42' },
    help: { type: 'boolean', default: false },
  },
});

if (values.help || !values.event) {
  console.log(`Conspectus device simulator

Usage: docker compose --profile sim run --rm simulator --event <slug> --device <id>:<token> [--device ...]
  --api URL            API base URL (default http://api:3000)
  --event SLUG         event slug
  --device ID:TOKEN    device credentials (repeatable)
  --devices FILE       JSON file: [{"deviceId": "...", "token": "..."}] (e.g. CSV registration output)
  --lat, --lon         centre of simulated movement
  --steps N            number of steps (default 60)
  --interval MS        wall-clock delay between steps (default 1000)
  --step-seconds S     measurement spacing between steps (default 10: the free tier allows one reading per device every 10 s)
  --live               timestamp messages with the current time (default: back-filled history)
  --protocol P         http (default), mqtt, ws, ttn or chirpstack
                       (ttn/chirpstack: --device <DevEUI>:<integration token>; sends network-server webhooks)
  --ws URL             WebSocket base URL (default: --api with http→ws)
  --mqtt URL           MQTT broker URL (default mqtt://api:1883; use mqtts://... for TLS)
  --scenario KIND      stationary, random_walk, waypoints, formation or vehicle (default: circular orbits)
  --seed N             random seed (same seed, same data; default 42)`);
  process.exit(values.help ? 0 : 1);
}

const devices: SimDevice[] = [
  ...(values.devices ? (JSON.parse(readFileSync(values.devices, 'utf8')) as SimDevice[]) : []),
  ...(values.device ?? []).map((d) => {
    const i = d.indexOf(':');
    return { deviceId: d.slice(0, i), token: d.slice(i + 1) };
  }),
];
if (!devices.length) { console.error('no devices given'); process.exit(1); }

const steps = Number(values.steps);
const stats = await runSimulation({
  apiUrl: values.api!, slug: values.event, devices, center: { lat: Number(values.lat), lon: Number(values.lon) },
  steps, intervalMs: Number(values.interval), stepSeconds: Number(values['step-seconds']),
  startTime: values.live ? new Date() : undefined, log: console.log,
  protocol: (['mqtt', 'ws', 'ttn', 'chirpstack'] as const).find((p) => p === values.protocol) ?? 'http', mqttUrl: values.mqtt, wsUrl: values.ws,
  seed: Number(values.seed),
  ...(values.scenario ? { scenario: { kind: values.scenario as any } } : {}),
});
console.log(JSON.stringify(stats, null, 2));
process.exit(stats.errors.length ? 2 : 0);
