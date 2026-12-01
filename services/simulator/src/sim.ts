/**
 * Conspectus device simulator. Self-contained (no Conspectus imports) so it can be
 * extracted into its own repository. Drives the real REST ingestion API, including
 * batches, duplicates, out-of-order delivery, offline buffering and retry with backoff.
 */
export interface SimDevice { deviceId: string; token: string }

export interface SimOptions {
  apiUrl: string;
  slug: string;
  devices: SimDevice[];
  center: { lat: number; lon: number };
  steps?: number;
  stepSeconds?: number;      // measurement spacing (device clock)
  intervalMs?: number;       // wall-clock delay between steps
  batchSize?: number;
  radiusMeters?: number;
  duplicateRate?: number;
  outOfOrderRate?: number;
  offline?: { deviceIndex: number; fromStep: number; toStep: number };
  startTime?: Date;
  seed?: number;
  fields?: { latitude: string; longitude: string };
  log?: (msg: string) => void;
  /** Transport: REST (default) or MQTT (QoS 1, results read from the device's ack topic). */
  protocol?: 'http' | 'mqtt';
  mqttUrl?: string;
  mqttCa?: string | Buffer;
}

export interface SimStats { generated: number; sent: number; accepted: number; duplicates: number; rejected: number; requests: number; retries: number; errors: string[] }

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function makeMessage(o: Required<Pick<SimOptions, 'center' | 'steps' | 'stepSeconds' | 'radiusMeters'>> & { fields: { latitude: string; longitude: string } },
  deviceId: string, deviceIndex: number, step: number, start: Date, runId: string): Record<string, unknown> {
  const angle = (step / Math.max(o.steps, 1)) * 2 * Math.PI + deviceIndex;
  const r = o.radiusMeters * (1 + deviceIndex * 0.25);
  const lat = o.center.lat + (r / 111_320) * Math.sin(angle);
  const lon = o.center.lon + (r / (111_320 * Math.cos((o.center.lat * Math.PI) / 180))) * Math.cos(angle);
  return {
    message_id: `${deviceId}-${runId}-${step}`,
    device_id: deviceId,
    timestamp: new Date(start.getTime() + step * o.stepSeconds * 1000).toISOString(),
    [o.fields.latitude]: Number(lat.toFixed(6)),
    [o.fields.longitude]: Number(lon.toFixed(6)),
    altitude: 40 + 5 * Math.sin(angle),
    battery: Math.max(0, Math.round(100 - step * 0.5 - deviceIndex)),
    speed: Number((8 + 4 * Math.cos(angle)).toFixed(2)),
    temperature: Number((24 + 6 * Math.sin(angle * 2)).toFixed(2)),
    flight_mode: step % 10 === 0 ? 'LOITER' : 'AUTO',
    armed: true,
  };
}

export async function runSimulation(opts: SimOptions): Promise<SimStats> {
  const o = {
    steps: 20, stepSeconds: 5, intervalMs: 0, batchSize: 10, radiusMeters: 300, duplicateRate: 0.05, outOfOrderRate: 0.05,
    seed: 42, fields: { latitude: 'latitude', longitude: 'longitude' }, log: () => {}, ...opts,
  };
  const rand = mulberry32(o.seed);
  const runId = Math.floor(rand() * 1e9).toString(36);
  const start = o.startTime ?? new Date(Date.now() - o.steps * o.stepSeconds * 1000);
  const stats: SimStats = { generated: 0, sent: 0, accepted: 0, duplicates: 0, rejected: 0, requests: 0, retries: 0, errors: [] };
  const buffers = o.devices.map(() => [] as Record<string, unknown>[]);
  const lastSent = o.devices.map(() => null as Record<string, unknown> | null);
  const url = `${o.apiUrl.replace(/\/$/, '')}/api/v1/ingest/${encodeURIComponent(o.slug)}/telemetry`;

  // ---- MQTT transport ----
  const mqttClients = new Map<string, any>();
  let mqttPublishes = 0;
  let mqttAcks = 0;
  async function mqttClient(dev: SimDevice): Promise<any> {
    let c = mqttClients.get(dev.deviceId);
    if (c) return c;
    const mqtt: any = await import('mqtt');
    const base = `conspectus/v1/${o.slug}/devices/${dev.deviceId}`;
    c = await mqtt.connectAsync(o.mqttUrl ?? 'mqtt://localhost:1883', {
      username: o.slug, password: dev.token, clientId: `sim-${dev.deviceId}-${runId}`, reconnectPeriod: 1000, connectTimeout: 10_000,
      ...(o.mqttCa ? { ca: o.mqttCa } : {}),
    });
    c.on('message', (_t: string, payload: Buffer) => {
      const body = JSON.parse(payload.toString());
      mqttAcks++;
      stats.accepted += body.accepted ?? 0;
      stats.duplicates += body.duplicates ?? 0;
      stats.rejected += body.rejected ?? 0;
    });
    await c.subscribeAsync(`${base}/ack`, { qos: 1 });
    mqttClients.set(dev.deviceId, c);
    return c;
  }
  async function publishMqtt(dev: SimDevice, batch: Record<string, unknown>[]): Promise<boolean> {
    try {
      const c = await mqttClient(dev);
      stats.requests++;
      // Resolves on PUBACK, which the platform sends only after the batch is committed.
      await c.publishAsync(`conspectus/v1/${o.slug}/devices/${dev.deviceId}/telemetry`, JSON.stringify({ messages: batch }), { qos: 1 });
      mqttPublishes++;
      stats.sent += batch.length;
      return true;
    } catch (e) {
      stats.errors.push(`${dev.deviceId}: MQTT ${(e as Error).message}`);
      return false;
    }
  }

  async function post(dev: SimDevice, batch: Record<string, unknown>[]): Promise<boolean> {
    if (o.protocol === 'mqtt') return publishMqtt(dev, batch);
    for (let attempt = 0; attempt < 6; attempt++) {
      if (attempt > 0) { stats.retries++; await sleep(Math.min(100 * 2 ** attempt, 3000)); }
      try {
        stats.requests++;
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${dev.token}` },
          body: JSON.stringify({ messages: batch }),
        });
        if (res.status === 429 || res.status >= 500) continue; // retryable
        const body: any = await res.json().catch(() => ({}));
        if (!res.ok) { stats.errors.push(`${dev.deviceId}: HTTP ${res.status} ${body.error ?? ''}`); return true; }
        stats.sent += batch.length;
        stats.accepted += body.accepted ?? 0;
        stats.duplicates += body.duplicates ?? 0;
        stats.rejected += body.rejected ?? 0;
        return true;
      } catch (e) {
        o.log(`network error (${(e as Error).message}); retrying`);
      }
    }
    return false; // keep buffered
  }

  for (let step = 0; step < o.steps; step++) {
    for (let i = 0; i < o.devices.length; i++) {
      const msg = makeMessage(o, o.devices[i].deviceId, i, step, start, runId);
      stats.generated++;
      buffers[i].push(msg);
      if (lastSent[i] && rand() < o.duplicateRate) buffers[i].push(lastSent[i]!); // retransmission
      const offline = o.offline && o.offline.deviceIndex === i && step >= o.offline.fromStep && step <= o.offline.toStep;
      if (offline) continue; // device buffers locally while offline
      if (buffers[i].length > 1 && rand() < o.outOfOrderRate) buffers[i].reverse();
      while (buffers[i].length) {
        const batch = buffers[i].slice(0, o.batchSize);
        if (!(await post(o.devices[i], batch))) break;
        buffers[i].splice(0, batch.length);
        lastSent[i] = batch[batch.length - 1];
      }
    }
    if (o.intervalMs) await sleep(o.intervalMs);
  }
  // Final flush (e.g. device that came back online).
  for (let i = 0; i < o.devices.length; i++) {
    while (buffers[i].length) {
      const batch = buffers[i].slice(0, o.batchSize);
      if (!(await post(o.devices[i], batch))) break;
      buffers[i].splice(0, batch.length);
    }
  }
  if (o.protocol === 'mqtt') {
    const deadline = Date.now() + 15_000;
    while (mqttAcks < mqttPublishes && Date.now() < deadline) await sleep(100);
    if (mqttAcks < mqttPublishes) stats.errors.push(`missing ${mqttPublishes - mqttAcks} ack messages`);
    await Promise.all([...mqttClients.values()].map((c) => c.endAsync()));
  }
  o.log(`simulation done: ${JSON.stringify(stats)}`);
  return stats;
}
