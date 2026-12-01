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

const D = { lat: 10.3105, lon: 123.9784 };
const E = { lat: 45.8326, lon: 6.8652 };
const R = { lat: 51.4545, lon: -2.5879 };
const S = { lat: 46.5197, lon: 8.0 };

export const DEMO_SCENARIOS: DemoScenario[] = [
  {
    id: 'drones', title: 'Drone swarm research',
    description: 'Five drones fly coordinated loops near a coastal airfield. Watch batteries drain, a no-fly zone trigger geofence alerts and low-battery warnings fire.',
    center: { ...D, zoom: 14 },
    schema: {
      fields: [
        { name: 'latitude', type: 'number', unit: '°' }, { name: 'longitude', type: 'number', unit: '°' },
        { name: 'altitude', type: 'number', unit: 'm' }, { name: 'battery', type: 'number', unit: '%', min: 0, max: 100, warningMin: 25 },
        { name: 'speed', type: 'number', unit: 'm/s' }, { name: 'temperature', type: 'number', unit: '°C', warningMax: 40 }, { name: 'mode', type: 'string' },
      ],
      mapping: { latitude: 'latitude', longitude: 'longitude', altitude: 'altitude', battery: 'battery', speed: 'speed' },
    },
    geofences: [{ name: 'No-fly zone', ring: box(D.lat, D.lon, 150, 100, 350, 250) }],
    rules: [{ name: 'Low battery', field: 'battery', op: '<', threshold: 20 }],
    devices: Array.from({ length: 5 }, (_, i) => ({ id: `drone-${i + 1}`, name: `Drone ${i + 1}` })),
    sample: (i, t) => {
      const s = t / 1000;
      const period = 600 + i * 60; // seconds per loop
      const a = (2 * Math.PI * s) / period + i * 1.3;
      const rad = 300 + i * 70;
      const battery = 100 - ((s / 12 + i * 9) % 95);
      return {
        latitude: r2(D.lat + rad * M * Math.sin(a), 6), longitude: r2(D.lon + rad * lonM(D.lat) * Math.cos(a), 6),
        altitude: r2(60 + 15 * Math.sin(a * 2)), battery: r2(battery, 1), speed: r2((2 * Math.PI * rad) / period, 1),
        temperature: r2(28 + 6 * Math.sin(s / 300 + i)), mode: battery < 20 ? 'RTL' : 'AUTO',
      };
    },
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
