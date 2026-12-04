/**
 * Public demo scenarios (ADR 0021). Synthetic, deterministic in time (positions and values are
 * functions of the clock), so every visitor sees the same continuous story and nothing random
 * accumulates. Each scenario is small by design: a few devices, one message per device per tick.
 */
export interface DemoScenario {
  id: string;
  title: string;
  description: string;
  center: { lat: number; lon: number; zoom: number };
  schema: { fields: { name: string; type: 'number' | 'string' | 'boolean'; unit?: string; label?: string; warningMax?: number; warningMin?: number; min?: number; max?: number }[]; mapping: Record<string, string> };
  geofences: { name: string; ring: [number, number][] }[]; // [lon, lat], closed
  rules: { name: string; field: string; op: '>' | '>=' | '<' | '<='; threshold: number }[];
  devices: { id: string; name: string }[];
  /** Message fields (without envelope) for device i at time t (ms). */
  sample: (i: number, t: number) => Record<string, number | string | boolean>;
}

const M = 1 / 111_320; // degrees latitude per metre
const lonM = (lat: number) => 1 / (111_320 * Math.cos((lat * Math.PI) / 180));
const box = (lat: number, lon: number, dxm: number, dym: number, w: number, h: number): [number, number][] => {
  const a = lon + dxm * lonM(lat), b = lat + dym * M, c = a + w * lonM(lat), d = b + h * M;
  return [[a, b], [c, b], [c, d], [a, d], [a, b]];
};
const r2 = (n: number, d = 2) => Number(n.toFixed(d));

const D = { lat: 45.4399, lon: 12.3263 }; // Venice: the search area covers the city and the lagoon around it; the no-fly zone is St Mark's (issue #25)
const E = { lat: 45.8326, lon: 6.8652 };
const R = { lat: 51.4545, lon: -2.5879 };
const S = { lat: 46.5197, lon: 8.0 };

export const DEMO_SCENARIOS: DemoScenario[] = [
  {
    id: 'drones', title: 'Drone search exercise',
    description: 'Five drones search the canals and lagoon of Venice for a missing boat. Each mission they fly out to new sectors, sweep them in lanes, and one drone finds the target and circles it while the others continue. Batteries drain, a no-fly zone over St Mark\'s triggers geofence alerts and low-battery warnings send drones home.',
    center: { ...D, zoom: 13 },
    schema: {
      fields: [
        { name: 'latitude', type: 'number', unit: '°' }, { name: 'longitude', type: 'number', unit: '°' },
        { name: 'altitude', type: 'number', unit: 'm' }, { name: 'battery', type: 'number', unit: '%', min: 0, max: 100, warningMin: 25 },
        { name: 'speed', type: 'number', unit: 'm/s' }, { name: 'temperature', type: 'number', unit: '°C', warningMax: 40 }, { name: 'mode', type: 'string' },
      ],
      mapping: { latitude: 'latitude', longitude: 'longitude', altitude: 'altitude', battery: 'battery', speed: 'speed' },
    },
    geofences: [{ name: 'No-fly zone', ring: box(D.lat, D.lon, 600, -900, 700, 500) }],
    rules: [{ name: 'Low battery', field: 'battery', op: '<', threshold: 20 }],
    devices: Array.from({ length: 5 }, (_, i) => ({ id: `drone-${i + 1}`, name: `Drone ${i + 1}` })),
    sample: (i, t) => searchMission(i, t),
  },
  {
    id: 'environment', title: 'Environmental monitoring',
    description: 'Six air-quality stations around an alpine valley report temperature, humidity, PM2.5 and wind. Pollution peaks trip a threshold alert.',
    center: { ...E, zoom: 13 },
    schema: {
      fields: [
        { name: 'latitude', type: 'number' }, { name: 'longitude', type: 'number' },
        { name: 'temperature', type: 'number', unit: '°C' }, { name: 'humidity', type: 'number', unit: '%' },
        { name: 'pm25', type: 'number', unit: 'µg/m³', label: 'PM2.5', warningMax: 35 }, { name: 'wind', type: 'number', unit: 'm/s' }, { name: 'battery', type: 'number', unit: '%' },
      ],
      mapping: { latitude: 'latitude', longitude: 'longitude', battery: 'battery' },
    },
    geofences: [{ name: 'Town centre', ring: box(E.lat, E.lon, -300, -300, 600, 600) }],
    rules: [{ name: 'Poor air quality', field: 'pm25', op: '>', threshold: 35 }],
    devices: Array.from({ length: 6 }, (_, i) => ({ id: `station-${i + 1}`, name: `Station ${i + 1}` })),
    sample: (i, t) => {
      const s = t / 1000;
      const ang = (i / 6) * 2 * Math.PI;
      return {
        latitude: r2(E.lat + 1200 * M * Math.sin(ang), 6), longitude: r2(E.lon + 1200 * lonM(E.lat) * Math.cos(ang), 6),
        temperature: r2(12 + 7 * Math.sin((2 * Math.PI * s) / 3600 + i / 2)), humidity: r2(60 + 20 * Math.cos(s / 900 + i)),
        pm25: r2(18 + 14 * Math.max(0, Math.sin((2 * Math.PI * s) / 1800 + i)) + (i === 2 ? 8 : 0), 1), wind: r2(3 + 2 * Math.sin(s / 200 + i)),
        battery: r2(95 - ((s / 600) % 40), 1),
      };
    },
  },
  {
    id: 'robots', title: 'Autonomous ground robotics',
    description: 'Four delivery robots patrol a logistics yard on rectangular routes. One route crosses a restricted loading bay; speed and payload are tracked.',
    center: { ...R, zoom: 17 },
    schema: {
      fields: [
        { name: 'latitude', type: 'number' }, { name: 'longitude', type: 'number' },
        { name: 'speed', type: 'number', unit: 'm/s', warningMax: 2 }, { name: 'payload', type: 'number', unit: 'kg' },
        { name: 'battery', type: 'number', unit: '%' }, { name: 'obstacle', type: 'boolean' },
      ],
      mapping: { latitude: 'latitude', longitude: 'longitude', speed: 'speed', battery: 'battery' },
    },
    geofences: [{ name: 'Restricted loading bay', ring: box(R.lat, R.lon, 40, 20, 40, 30) }],
    rules: [{ name: 'Over speed', field: 'speed', op: '>', threshold: 2.2 }],
    devices: Array.from({ length: 4 }, (_, i) => ({ id: `robot-${i + 1}`, name: `Robot ${i + 1}` })),
    sample: (i, t) => {
      const s = t / 1000 + i * 37;
      const w = 60 + i * 15, h = 40 + i * 10, per = 2 * (w + h);
      const d = (s * (1.2 + i * 0.2)) % per;
      const [x, y] = d < w ? [d, 0] : d < w + h ? [w, d - w] : d < 2 * w + h ? [2 * w + h - d, h] : [0, per - d];
      return {
        latitude: r2(R.lat + (y - 10 - i * 8) * M, 7), longitude: r2(R.lon + (x - 20) * lonM(R.lat), 7),
        speed: r2(1.2 + i * 0.2 + (Math.sin(s / 20) > 0.95 ? 1.2 : 0), 2), payload: r2(20 + 10 * i + 5 * Math.sin(s / 300)),
        battery: r2(100 - ((s / 30) % 80), 1), obstacle: Math.sin(s / 13 + i) > 0.97,
      };
    },
  },
  {
    id: 'search-rescue', title: 'Search-and-rescue simulation',
    description: 'Six search teams sweep expanding squares across mountain sectors. Heart rate and team location are monitored; leaving the search area raises an alert.',
    center: { ...S, zoom: 14 },
    schema: {
      fields: [
        { name: 'latitude', type: 'number' }, { name: 'longitude', type: 'number' },
        { name: 'heart_rate', type: 'number', unit: 'bpm', label: 'Heart rate', warningMax: 165 }, { name: 'altitude', type: 'number', unit: 'm' }, { name: 'battery', type: 'number', unit: '%' },
      ],
      mapping: { latitude: 'latitude', longitude: 'longitude', altitude: 'altitude', battery: 'battery' },
    },
    geofences: [{ name: 'Search area', ring: box(S.lat, S.lon, -900, -900, 1800, 1800) }],
    rules: [{ name: 'High heart rate', field: 'heart_rate', op: '>', threshold: 170 }],
    devices: Array.from({ length: 6 }, (_, i) => ({ id: `team-${i + 1}`, name: `Team ${i + 1}` })),
    sample: (i, t) => {
      const s = t / 1000;
      const cx = ((i % 3) - 1) * 600, cy = (Math.floor(i / 3) - 0.5) * 600;
      const leg = Math.floor(((s / 60) % 40)); // expanding square legs (1 per minute)
      const len = 40 * Math.ceil((leg + 1) / 2);
      const dir = leg % 4;
      const f = ((s / 60) % 1) * len;
      const off = 40 * Math.ceil(leg / 2);
      const [x, y] = dir === 0 ? [f - off, -off] : dir === 1 ? [off, f - off] : dir === 2 ? [off - f, off] : [-off, off - f];
      return {
        latitude: r2(S.lat + (cy + y) * M, 6), longitude: r2(S.lon + (cx + x) * lonM(S.lat), 6),
        heart_rate: Math.round(120 + 30 * Math.sin(s / 240 + i) + (i === 4 ? 25 : 0)), altitude: Math.round(1900 + (cy + y) * 0.3),
        battery: r2(100 - ((s / 400 + i * 7) % 70), 1),
      };
    },
  },
];

export const demoScenario = (id: string) => DEMO_SCENARIOS.find((s) => s.id === id) ?? null;

/* ---- Drone search exercise (issue #26) ----
 * Deterministic in time: every 20-minute mission each drone takes off from the base, flies to a sector
 * (sectors rotate between missions, so drones cover different parts of the map), sweeps it in lanes
 * (lawnmower pattern), and returns. In each mission one drone finds the target in its sector and circles
 * it for the rest of the sweep. Battery drains while flying and recharges on the ground; drone 5 drains
 * fastest, so it sometimes turns home early with a low-battery warning. Batteries are swapped before each mission and
 * charge after landing.
 */
const MISSION_S = 1200;
const BASE_N = -1500, BASE_E = -1700; // launch site (metres from the scenario centre)
const SECTORS: [number, number][] = [[900, -1400], [1300, 200], [700, 1600], [-200, 2100], [-1200, 1300], [-1600, -200], [-400, -900], [200, 500]];
const SECTOR_W = 700, SECTOR_H = 520, LANE = 130, TRANSIT_V = 14, SWEEP_V = 8;

function lawnmower(t: number): { n: number; e: number; len: number } {
  // Lanes run east-west, stepping north; returns the offset from the sector's south-west corner.
  const lanes = Math.floor(SECTOR_H / LANE) + 1;
  const len = lanes * SECTOR_W + (lanes - 1) * LANE;
  let d = Math.min(Math.max(t * SWEEP_V, 0), len);
  for (let k = 0; k < lanes; k++) {
    if (d <= SECTOR_W) return { n: k * LANE, e: k % 2 === 0 ? d : SECTOR_W - d, len };
    d -= SECTOR_W;
    if (k < lanes - 1) { if (d <= LANE) return { n: k * LANE + d, e: k % 2 === 0 ? SECTOR_W : 0, len }; d -= LANE; }
  }
  return { n: (lanes - 1) * LANE, e: (lanes - 1) % 2 === 0 ? SECTOR_W : 0, len };
}

function searchMission(i: number, t: number): Record<string, number | string> {
  const s = t / 1000 + i * 37; // small per-drone stagger
  const mission = Math.floor(s / MISSION_S);
  const m = s - mission * MISSION_S;
  const [sn, se] = SECTORS[(i * 3 + mission * 5) % SECTORS.length];
  const base = { n: BASE_N, e: BASE_E };
  const start = { n: sn - SECTOR_H / 2, e: se - SECTOR_W / 2 };
  const ground = 45; // seconds on the ground (battery swap) at the start of each mission
  const transit = Math.hypot(start.n - base.n, start.e - base.e) / TRANSIT_V;
  const sweepEnd = ground + transit + lawnmower(0).len / SWEEP_V;
  const finds = i === mission % 5; // one drone finds the target each mission
  const findAt = (lawnmower(0).len / SWEEP_V) * (0.45 + ((mission * 7) % 5) * 0.08);
  const drain = i === 4 ? 0.12 : 0.042 + i * 0.008; // % per second in the air; drone 5 has a tired battery
  const reserveAt = ground + (100 - 30) / drain; // the battery reaches its 30 % reserve here
  const leaveAt = Math.min(sweepEnd, reserveAt);
  const lerp = (a: { n: number; e: number }, b: { n: number; e: number }, f: number) => ({ n: a.n + (b.n - a.n) * f, e: a.e + (b.e - a.e) * f });

  /** Position while outbound or searching, at mission time x (ground ≤ x ≤ sweepEnd). */
  const outbound = (x: number): { n: number; e: number; alt: number; speed: number; mode: string } => {
    if (x < ground + transit) return { ...lerp(base, start, (x - ground) / transit), alt: Math.min(70, (x - ground) * 3), speed: TRANSIT_V, mode: 'TRANSIT' };
    const ts = x - ground - transit;
    if (finds && ts >= findAt) {
      const p = lawnmower(findAt), a = (ts - findAt) / 9; // circle the target (radius 45 m), starting where it was found
      return { n: start.n + p.n + 45 * Math.sin(a), e: start.e + p.e + 45 * (Math.cos(a) - 1), alt: 40, speed: 5, mode: 'TARGET FOUND' };
    }
    const p = lawnmower(ts);
    return { n: start.n + p.n, e: start.e + p.e, alt: 70, speed: SWEEP_V, mode: 'SEARCH' };
  };

  let pos: { n: number; e: number; alt: number; speed: number; mode: string };
  let battery: number;
  if (m < ground) {
    pos = { ...base, alt: 0, speed: 0, mode: 'LANDED' };
    battery = 100;
  } else if (m < leaveAt) {
    pos = outbound(m);
    battery = 100 - (m - ground) * drain;
  } else {
    // Return to base from wherever the drone was when it left (end of sweep, or battery reserve).
    const from = outbound(leaveAt);
    const dur = Math.max(1, Math.hypot(from.n - base.n, from.e - base.e) / TRANSIT_V);
    const f = Math.min(1, (m - leaveAt) / dur);
    const low = leaveAt < sweepEnd;
    pos = f < 1 ? { ...lerp(from, base, f), alt: Math.max(5, from.alt * (1 - f * 0.9)), speed: TRANSIT_V, mode: low ? 'RTL (low battery)' : 'RTL' } : { ...base, alt: 0, speed: 0, mode: 'LANDED' };
    battery = 100 - (leaveAt - ground + Math.min(m - leaveAt, dur)) * drain;
    if (f >= 1) battery = Math.min(100, Math.max(5, battery) + (m - leaveAt - dur) * 0.25); // charging after landing
  }
  return {
    latitude: r2(D.lat + pos.n * M, 6), longitude: r2(D.lon + pos.e * lonM(D.lat), 6), altitude: r2(pos.alt),
    battery: r2(Math.max(5, Math.min(100, battery)), 1), speed: r2(pos.speed, 1),
    temperature: r2(9 + 5 * Math.sin(t / 1000 / 900 + i) + pos.alt / 40, 1), mode: pos.mode,
  };
}
