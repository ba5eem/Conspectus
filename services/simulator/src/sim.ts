/**
 * Conspectus device simulator. Self-contained (no Conspectus imports) so it can be
 * extracted into its own repository. Drives the real ingestion API (REST, MQTT or WebSocket), including
 * batches, duplicates, out-of-order delivery, offline buffering and retry with backoff.
 */
import { messageAt, type ScenarioConfig, type ScenarioKind } from './scenarios.ts';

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
  /**
   * Transport: REST (default), MQTT (QoS 1, results on the ack topic), WebSocket (results in ack
   * frames), or a LoRaWAN network-server webhook ('ttn' = The Things Stack, 'chirpstack'). For the
   * LoRaWAN modes, deviceId is the DevEUI and token is the integration token.
   */
  protocol?: 'http' | 'mqtt' | 'ws' | 'ttn' | 'chirpstack';
  /** WebSocket base URL; defaults to apiUrl with http→ws. */
  wsUrl?: string;
  mqttUrl?: string;
  mqttCa?: string | Buffer;
  /** Scenario generator (S23) instead of the default orbit: same scenarios as the dashboard simulator. */
  scenario?: { kind: ScenarioKind; batteryDrainPerHour?: number; noise?: number; speedMps?: number };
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
    steps: 20, stepSeconds: 10, intervalMs: 0, batchSize: 10, radiusMeters: 300, duplicateRate: 0.05, outOfOrderRate: 0.05,
    seed: 42, fields: { latitude: 'latitude', longitude: 'longitude' }, log: () => {}, ...opts,
  };
  const rand = mulberry32(o.seed);
  const runId = Math.floor(rand() * 1e9).toString(36);
  const start = o.startTime ?? new Date(Date.now() - o.steps * o.stepSeconds * 1000);
  const stats: SimStats = { generated: 0, sent: 0, accepted: 0, duplicates: 0, rejected: 0, requests: 0, retries: 0, errors: [] };
  const buffers = o.devices.map(() => [] as Record<string, unknown>[]);
  const lastSent = o.devices.map(() => null as Record<string, unknown> | null);
  const url = `${o.apiUrl.replace(/\/$/, '')}/api/v1/ingest/${encodeURIComponent(o.slug)}/telemetry`;
  const scenarioCfg: ScenarioConfig | null = o.scenario ? {
    kind: o.scenario.kind, seed: o.seed, deviceCount: o.devices.length, intervalSeconds: o.stepSeconds, center: o.center, radiusMeters: o.radiusMeters,
    speedMps: o.scenario.speedMps, batteryDrainPerHour: o.scenario.batteryDrainPerHour, noise: o.scenario.noise,
    fields: [{ name: 'temperature', type: 'number', min: -10, max: 45 }, { name: 'flight_mode', type: 'string', enum: ['AUTO', 'LOITER'] }, { name: 'armed', type: 'boolean' }],
    mapping: { latitude: o.fields.latitude, longitude: o.fields.longitude, altitude: 'altitude', battery: 'battery', speed: 'speed', heading: 'heading' },
  } : null;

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

  // ---- WebSocket transport (Node's built-in WebSocket; first-frame auth, as a browser would) ----
  interface WsConn { ws: WebSocket; pending: Map<string, { resolve: (b: any) => void; reject: (e: Error) => void }> }
  const wsConns = new Map<string, Promise<WsConn>>();
  let wsRef = 0;
  const wsBase = (o.wsUrl ?? o.apiUrl.replace(/^http/, 'ws')).replace(/\/$/, '');
  function wsConnect(dev: SimDevice): Promise<WsConn> {
    let p = wsConns.get(dev.deviceId);
    if (p) return p;
    p = new Promise<WsConn>((resolve, reject) => {
      const ws = new WebSocket(`${wsBase}/api/v1/ingest/${encodeURIComponent(o.slug)}/ws`);
      const conn: WsConn = { ws, pending: new Map() };
      ws.onopen = () => ws.send(JSON.stringify({ type: 'auth', token: dev.token }));
      ws.onmessage = (e) => {
        const f = JSON.parse(String(e.data));
        if (f.type === 'ready') return resolve(conn);
        const w = conn.pending.get(String(f.ref));
        if (!w) return;
        conn.pending.delete(String(f.ref));
        if (f.type === 'ack') w.resolve(f); else w.reject(new Error(`${f.code}: ${f.message}`));
      };
      ws.onclose = (e) => {
        wsConns.delete(dev.deviceId);
        const err = new Error(`closed ${e.code} ${e.reason}`);
        reject(err);
        for (const w of conn.pending.values()) w.reject(err);
      };
      ws.onerror = () => {};
    });
    p.catch(() => {});
    wsConns.set(dev.deviceId, p);
    return p;
  }
  async function sendWs(dev: SimDevice, batch: Record<string, unknown>[]): Promise<boolean> {
    for (let attempt = 0; attempt < 6; attempt++) {
      if (attempt > 0) { stats.retries++; await sleep(Math.min(100 * 2 ** attempt, 3000)); }
      try {
        const c = await wsConnect(dev);
        const ref = String(++wsRef);
        stats.requests++;
        // Resolves on the ack frame, which the platform sends only after the batch is committed.
        const ack: any = await new Promise((resolve, reject) => {
          c.pending.set(ref, { resolve, reject });
          c.ws.send(JSON.stringify({ type: 'telemetry', ref, messages: batch }));
        });
        stats.sent += batch.length;
        stats.accepted += ack.accepted ?? 0;
        stats.duplicates += ack.duplicates ?? 0;
        stats.rejected += ack.rejected ?? 0;
        return true;
      } catch (e) {
        const msg = (e as Error).message;
        if (/closed 44(01|04|09)/.test(msg)) { stats.errors.push(`${dev.deviceId}: WebSocket ${msg}`); return true; } // not retryable
        o.log(`websocket error (${msg}); reconnecting`);
      }
    }
    return false; // keep buffered
  }

  // ---- LoRaWAN network-server webhooks (one HTTP call per uplink, Cayenne LPP payload) ----
  const fcnt = new Map<string, number>();
  function lpp(m: Record<string, unknown>): Buffer {
    const parts: Buffer[] = [];
    const lat = m[o.fields.latitude] as number;
    const lon = m[o.fields.longitude] as number;
    const t = Buffer.alloc(4); t.writeUInt8(1, 0); t.writeUInt8(0x67, 1); t.writeInt16BE(Math.round(Number(m.temperature) * 10), 2); parts.push(t);
    const g = Buffer.alloc(11); g.writeUInt8(2, 0); g.writeUInt8(0x88, 1);
    g.writeIntBE(Math.round(lat * 10000), 2, 3); g.writeIntBE(Math.round(lon * 10000), 5, 3); g.writeIntBE(Math.round(Number(m.altitude) * 100), 8, 3); parts.push(g);
    const b = Buffer.alloc(4); b.writeUInt8(3, 0); b.writeUInt8(0x02, 1); b.writeInt16BE(Math.round(Number(m.battery) * 100), 2); parts.push(b);
    return Buffer.concat(parts);
  }
  function webhookBody(dev: SimDevice, m: Record<string, unknown>): unknown {
    const devEui = dev.deviceId.toLowerCase();
    const n = (fcnt.get(devEui) ?? 0) + 1;
    fcnt.set(devEui, n);
    const time = String(m.timestamp);
    const decoded = { latitude: m[o.fields.latitude], longitude: m[o.fields.longitude], temperature: m.temperature, battery: m.battery, altitude: m.altitude };
    const payload = lpp(m).toString('base64');
    const rssi = -60 - Math.round(rand() * 50);
    const snr = Math.round((rand() * 15 - 5) * 10) / 10;
    if (o.protocol === 'ttn') {
      return {
        end_device_ids: { device_id: `sim-${devEui.slice(-4)}`, dev_eui: devEui.toUpperCase(), application_ids: { application_id: 'conspectus-sim' } },
        received_at: time,
        uplink_message: {
          f_port: 1, f_cnt: n, frm_payload: payload, decoded_payload: decoded, received_at: time,
          rx_metadata: [{ gateway_ids: { gateway_id: 'sim-gw-1' }, rssi, channel_rssi: rssi, snr }, { gateway_ids: { gateway_id: 'sim-gw-2' }, rssi: rssi - 12, snr: snr - 3 }],
          settings: { data_rate: { lora: { bandwidth: 125000, spreading_factor: 7 } }, frequency: '868100000' },
        },
      };
    }
    return {
      deduplicationId: `${devEui.slice(0, 8)}-0000-4000-8000-${String(n).padStart(12, '0')}`, time,
      deviceInfo: { devEui, deviceName: `sim-${devEui.slice(-4)}`, applicationName: 'conspectus-sim' },
      fCnt: n, fPort: 1, data: payload, object: decoded,
      rxInfo: [{ gatewayId: 'sim-gw-1', rssi, snr }], txInfo: { frequency: 868100000, modulation: { lora: { bandwidth: 125000, spreadingFactor: 7 } } },
    };
  }
  async function postLorawan(dev: SimDevice, batch: Record<string, unknown>[]): Promise<boolean> {
    const hook = `${o.apiUrl.replace(/\/$/, '')}/api/v1/ingest/${encodeURIComponent(o.slug)}/lorawan/${o.protocol}${o.protocol === 'chirpstack' ? '?event=up' : ''}`;
    for (const m of batch) {
      const body = JSON.stringify(webhookBody(dev, m));
      let delivered = false;
      for (let attempt = 0; attempt < 6 && !delivered; attempt++) {
        if (attempt > 0) { stats.retries++; await sleep(Math.min(100 * 2 ** attempt, 3000)); }
        try {
          stats.requests++;
          const res = await fetch(hook, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${dev.token}` }, body });
          if (res.status === 429 || res.status >= 500) continue; // network servers retry these
          const r: any = await res.json().catch(() => ({}));
          delivered = true;
          stats.sent++;
          if (r.status === 'accepted') stats.accepted++;
          else if (r.status === 'duplicate') stats.duplicates++;
          else { stats.rejected++; stats.errors.push(`${dev.deviceId}: ${res.status} ${r.reason ?? r.error ?? (r.errors ?? []).join('; ')}`); }
        } catch (e) { o.log(`network error (${(e as Error).message}); retrying`); }
      }
      if (!delivered) return false;
    }
    return true;
  }

  async function post(dev: SimDevice, batch: Record<string, unknown>[]): Promise<boolean> {
    if (o.protocol === 'mqtt') return publishMqtt(dev, batch);
    if (o.protocol === 'ttn' || o.protocol === 'chirpstack') return postLorawan(dev, batch);
    if (o.protocol === 'ws') return sendWs(dev, batch);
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
      const msg = scenarioCfg
        ? messageAt(scenarioCfg, o.devices[i].deviceId, i, step, start.getTime() + step * o.stepSeconds * 1000, runId)
        : makeMessage(o, o.devices[i].deviceId, i, step, start, runId);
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
  if (o.protocol === 'ws') {
    for (const p of wsConns.values()) { try { (await p).ws.close(1000, 'done'); } catch { /* already closed */ } }
  }
  o.log(`simulation done: ${JSON.stringify(stats)}`);
  return stats;
}
