/**
 * Deterministic device scenarios (S23). Self-contained (no Conspectus imports) so the simulator can
 * be extracted into its own package; also used by the platform's researcher simulator, which sends
 * the generated messages through the genuine ingestion pipeline.
 *
 * Everything is a pure function of (config, seed, device index, step): the same seed always
 * produces the same telemetry, including which steps are offline, duplicated or invalid. That makes
 * runs reproducible for tests and lets a restarted runner regenerate buffered (offline) messages.
 */

export const SCENARIO_KINDS = ['stationary', 'random_walk', 'waypoints', 'formation', 'vehicle'] as const;
export type ScenarioKind = (typeof SCENARIO_KINDS)[number];

export interface FieldSpec { name: string; type: string; min?: number; max?: number; enum?: string[] }
export interface ScenarioMapping { latitude?: string; longitude?: string; altitude?: string; battery?: string; speed?: string; heading?: string; signal?: string }

export interface ScenarioConfig {
  kind: ScenarioKind;
  seed: number;
  deviceCount: number;
  intervalSeconds: number;
  center: { lat: number; lon: number };
  /** Spread or path size in metres. */
  radiusMeters?: number;
  /** Waypoint route (lat, lon); generated around the centre when omitted. */
  waypoints?: [number, number][];
  /** Ground speed for moving scenarios (m/s). */
  speedMps?: number;
  /** Battery percentage lost per hour of simulated time. */
  batteryDrainPerHour?: number;
  /** Relative sensor noise (0..1 of each field's range). */
  noise?: number;
  /** Fraction of time each device is offline (intermittent connectivity; data is buffered and sent late). */
  dropoutRate?: number;
  /** Fraction of messages sent twice (same message_id). */
  duplicateRate?: number;
  /** Fraction of messages made invalid on purpose (wrong type / missing timestamp). */
  invalidRate?: number;
  /** Route through this point (e.g. a geofence centre) to produce geofence entries and exits. */
  violationTarget?: { lat: number; lon: number } | null;
  fields: FieldSpec[];
  mapping: ScenarioMapping;
}

/** Same PRNG as the CLI simulator: 32-bit, fast, good enough for synthetic data. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** Deterministic value in [0,1) for (seed, device, step, salt) without keeping PRNG state. */
export function hash01(seed: number, device: number, step: number, salt: number): number {
  let h = (seed ^ Math.imul(device + 1, 0x9e3779b1) ^ Math.imul(step + 1, 0x85ebca77) ^ Math.imul(salt + 1, 0xc2b2ae3d)) >>> 0;
  h ^= h >>> 16; h = Math.imul(h, 0x7feb352d); h ^= h >>> 15; h = Math.imul(h, 0x846ca68b); h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

const M_PER_DEG_LAT = 111_320;
const offset = (c: { lat: number; lon: number }, northM: number, eastM: number) => ({
  lat: c.lat + northM / M_PER_DEG_LAT,
  lon: c.lon + eastM / (M_PER_DEG_LAT * Math.cos((c.lat * Math.PI) / 180)),
});
const distM = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) => {
  const n = (b.lat - a.lat) * M_PER_DEG_LAT;
  const e = (b.lon - a.lon) * M_PER_DEG_LAT * Math.cos((a.lat * Math.PI) / 180);
  return Math.hypot(n, e);
};
const bearing = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) => {
  const n = b.lat - a.lat;
  const e = (b.lon - a.lon) * Math.cos((a.lat * Math.PI) / 180);
  return ((Math.atan2(e, n) * 180) / Math.PI + 360) % 360;
};

/** Position along a closed route after travelling `metres`. */
function alongRoute(route: { lat: number; lon: number }[], metres: number) {
  const legs = route.map((p, i) => ({ a: p, b: route[(i + 1) % route.length] }));
  const total = legs.reduce((s, l) => s + distM(l.a, l.b), 0) || 1;
  let m = ((metres % total) + total) % total;
  for (const l of legs) {
    const d = distM(l.a, l.b);
    if (m <= d && d > 0) {
      const f = m / d;
      return { lat: l.a.lat + (l.b.lat - l.a.lat) * f, lon: l.a.lon + (l.b.lon - l.a.lon) * f, heading: bearing(l.a, l.b) };
    }
    m -= d;
  }
  return { ...route[0], heading: 0 };
}

export function routeFor(cfg: ScenarioConfig): { lat: number; lon: number }[] {
  const r = cfg.radiusMeters ?? 300;
  if (cfg.waypoints && cfg.waypoints.length >= 2) return cfg.waypoints.map(([lat, lon]) => ({ lat, lon }));
  const base = [0, 72, 144, 216, 288].map((deg) => offset(cfg.center, r * Math.cos((deg * Math.PI) / 180), r * Math.sin((deg * Math.PI) / 180)));
  if (cfg.violationTarget) base.splice(2, 0, cfg.violationTarget); // detour through the target zone
  return base;
}

/** Where device `d` is at step `s` (null for scenarios without movement when no GPS is mapped). */
export function positionAt(cfg: ScenarioConfig, d: number, s: number): { lat: number; lon: number; speed: number; heading: number } {
  const r = cfg.radiusMeters ?? 300;
  const v = cfg.speedMps ?? (cfg.kind === 'vehicle' ? 12 : 5);
  const t = s * cfg.intervalSeconds;
  switch (cfg.kind) {
    case 'stationary': {
      const p = offset(cfg.center, (hash01(cfg.seed, d, 0, 1) - 0.5) * 2 * r, (hash01(cfg.seed, d, 0, 2) - 0.5) * 2 * r);
      return { ...p, speed: 0, heading: 0 };
    }
    case 'random_walk': {
      // Smooth wandering in O(1): a sum of slow sinusoids with per-device random phases and
      // frequencies (no state, no loop over past steps), bounded by the radius.
      const ph = (k: number) => hash01(cfg.seed, d, 0, 50 + k) * 2 * Math.PI;
      const fq = (k: number) => (0.5 + hash01(cfg.seed, d, 0, 60 + k)) * v / Math.max(r, 1);
      const n = r * 0.6 * Math.sin(fq(0) * t + ph(0)) + r * 0.3 * Math.sin(fq(1) * 2.3 * t + ph(1));
      const e = r * 0.6 * Math.cos(fq(2) * t + ph(2)) + r * 0.3 * Math.sin(fq(3) * 1.7 * t + ph(3));
      const dn = r * 0.6 * fq(0) * Math.cos(fq(0) * t + ph(0)) + r * 0.3 * fq(1) * 2.3 * Math.cos(fq(1) * 2.3 * t + ph(1));
      const de = -r * 0.6 * fq(2) * Math.sin(fq(2) * t + ph(2)) + r * 0.3 * fq(3) * 1.7 * Math.cos(fq(3) * 1.7 * t + ph(3));
      return { ...offset(cfg.center, n, e), speed: Number(Math.hypot(dn, de).toFixed(2)), heading: Number((((Math.atan2(de, dn) * 180) / Math.PI + 360) % 360).toFixed(1)) };
    }
    case 'waypoints': {
      const p = alongRoute(routeFor(cfg), v * t + d * 40);
      return { lat: p.lat, lon: p.lon, speed: v, heading: p.heading };
    }
    case 'formation': {
      // Leader follows the route; others hold a V formation behind it (20 m spacing).
      const lead = alongRoute(routeFor(cfg), v * t);
      if (d === 0) return { lat: lead.lat, lon: lead.lon, speed: v, heading: lead.heading };
      const side = d % 2 === 1 ? 1 : -1, rank = Math.ceil(d / 2);
      const back = -20 * rank, across = 20 * rank * side, h = (lead.heading * Math.PI) / 180;
      const p = offset(lead, back * Math.cos(h) - across * Math.sin(h), back * Math.sin(h) + across * Math.cos(h));
      return { ...p, speed: v, heading: lead.heading };
    }
    case 'vehicle': {
      // Rectangular "block" circuit with slowdowns at corners.
      const w = r * 1.6, h2 = r;
      const route = [offset(cfg.center, -h2 / 2, -w / 2), offset(cfg.center, -h2 / 2, w / 2), offset(cfg.center, h2 / 2, w / 2), offset(cfg.center, h2 / 2, -w / 2)];
      if (cfg.violationTarget) route.splice(1, 0, cfg.violationTarget);
      const p = alongRoute(route, v * t + d * 150);
      const corner = Math.abs(Math.sin((t / 20) * Math.PI));
      return { lat: p.lat, lon: p.lon, speed: Number((v * (0.4 + 0.6 * corner)).toFixed(2)), heading: p.heading };
    }
  }
}

export interface StepPlan { online: boolean; duplicate: boolean; invalid: boolean }

/** Connectivity and fault injection for (device, step). Offline periods last ~5–20 steps. */
export function planAt(cfg: ScenarioConfig, d: number, s: number): StepPlan {
  const drop = cfg.dropoutRate ?? 0;
  // Offline windows: blocks of 20 steps, each block offline for a prefix proportional to dropoutRate.
  const block = Math.floor(s / 20);
  const offlineLen = drop > 0 && hash01(cfg.seed, d, block, 10) < Math.min(1, drop * 2) ? Math.round(20 * Math.min(0.9, drop * 2) * (0.5 + hash01(cfg.seed, d, block, 11) / 2)) : 0;
  const online = s % 20 >= offlineLen;
  return {
    online,
    duplicate: hash01(cfg.seed, d, s, 12) < (cfg.duplicateRate ?? 0),
    invalid: hash01(cfg.seed, d, s, 13) < (cfg.invalidRate ?? 0),
  };
}

/** The message device `d` measures at step `s` (timestamp from `epochMs`). */
export function messageAt(cfg: ScenarioConfig, deviceKey: string, d: number, s: number, epochMs: number, runId: string): Record<string, unknown> {
  const msg: Record<string, unknown> = { message_id: `${deviceKey}-${runId}-${s}`, device_id: deviceKey, timestamp: new Date(epochMs).toISOString() };
  const m = cfg.mapping;
  const pos = positionAt(cfg, d, s);
  const hours = (s * cfg.intervalSeconds) / 3600;
  const noise = cfg.noise ?? 0.05;
  const semantic: Record<string, number> = {
    latitude: Number(pos.lat.toFixed(6)), longitude: Number(pos.lon.toFixed(6)),
    altitude: Number((cfg.kind === 'formation' ? 60 + 8 * Math.sin(s / 15 + d) : 20 + 3 * Math.sin(s / 30)).toFixed(1)),
    battery: Number(Math.max(0, 100 - d * 2 - (cfg.batteryDrainPerHour ?? 10) * hours).toFixed(1)),
    speed: pos.speed, heading: Number(pos.heading.toFixed(1)),
    signal: Math.round(-60 - 25 * hash01(cfg.seed, d, s, 20)),
  };
  const mapped = new Set<string>();
  for (const [sem, field] of Object.entries(m)) {
    if (!field || semantic[sem] === undefined) continue;
    if (cfg.kind === 'stationary' && (sem === 'speed' || sem === 'heading')) { msg[field] = 0; mapped.add(field); continue; }
    msg[field] = semantic[sem];
    mapped.add(field);
  }
  for (const f of cfg.fields) {
    if (mapped.has(f.name)) continue;
    const r = hash01(cfg.seed, d, s, 30 + f.name.length);
    switch (f.type) {
      case 'number': case 'integer': {
        const lo = f.min ?? 0, hi = f.max ?? (f.min !== undefined ? f.min + 50 : 40);
        const mid = (lo + hi) / 2, span = hi - lo;
        // Slow daily-style drift plus noise, kept within [min, max].
        let v = mid + 0.25 * span * Math.sin(s / 40 + d) + (r - 0.5) * 2 * noise * span;
        v = Math.min(hi, Math.max(lo, v));
        msg[f.name] = f.type === 'integer' ? Math.round(v) : Number(v.toFixed(2));
        break;
      }
      case 'boolean': msg[f.name] = r > 0.1; break;
      case 'timestamp': msg[f.name] = msg.timestamp; break;
      case 'json': break;
      default: msg[f.name] = f.enum?.length ? f.enum[Math.floor(r * f.enum.length) % f.enum.length] : 'ok';
    }
  }
  return msg;
}

/** A deliberately invalid version of a message (for testing validation and the rejected-message view). */
export function corrupt(msg: Record<string, unknown>, cfg: ScenarioConfig, d: number, s: number): Record<string, unknown> {
  const numeric = cfg.fields.find((f) => f.type === 'number' || f.type === 'integer');
  if (numeric && hash01(cfg.seed, d, s, 40) < 0.5) return { ...msg, [numeric.name]: 'not-a-number' };
  const { timestamp: _t, ...rest } = msg;
  return rest;
}
