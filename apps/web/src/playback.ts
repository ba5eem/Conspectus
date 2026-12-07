/**
 * Pure playback helpers (ADR 0012), kept free of React/DOM so they are unit-tested.
 * A track is a list of [epochMs, lat, lon] measured points, sorted by time.
 */
export type Point = [number, number, number];
export type PositionStatus = 'measured' | 'interpolated' | 'last-known' | 'stale';

export interface PositionAt {
  lat: number;
  lon: number;
  status: PositionStatus;
  /** Time of the measurement the position is based on (the earlier one when interpolated). */
  basedOn: number;
  /** Seconds since that measurement. */
  ageSeconds: number;
}

/** A gap is a stretch with no data longer than this: 3× the device's typical interval, at least 30 s. */
export function gapThresholdMs(medianIntervalSeconds: number | null | undefined): number {
  const m = medianIntervalSeconds && medianIntervalSeconds > 0 ? medianIntervalSeconds : 10;
  return Math.max(3 * m * 1000, 30_000);
}

/** Index of the last point with time <= t, or -1. */
export function lastIndexAtOrBefore(points: Point[], t: number): number {
  let lo = 0;
  let hi = points.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid][0] <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

/** Wrap a longitude into [-180, 180). */
export function wrapLon(lon: number): number {
  const w = ((((lon + 180) % 360) + 360) % 360) - 180;
  return w === -180 && lon > 0 ? 180 : w;
}

/** Shortest signed longitude change from a to b, in (-180, 180]: crossing the antimeridian is a short hop. */
export function lonDelta(a: number, b: number): number {
  let d = (((b - a) % 360) + 360) % 360;
  if (d > 180) d -= 360;
  return d;
}

/**
 * Position at time t. Exact (within 1 s) → measured. Between two points closer together than the gap
 * threshold → linear interpolation, labelled as such. Otherwise the last known point, marked stale
 * once it is older than the gap threshold. Before the first point → null (no position yet).
 */
export function positionAt(points: Point[], t: number, gapMs: number): PositionAt | null {
  const i = lastIndexAtOrBefore(points, t);
  if (i < 0) return null;
  const [pt, plat, plon] = points[i];
  const age = t - pt;
  if (age <= 1000) return { lat: plat, lon: plon, status: 'measured', basedOn: pt, ageSeconds: age / 1000 };
  const next = points[i + 1];
  if (next && next[0] - pt <= gapMs) {
    const f = (t - pt) / (next[0] - pt);
    return { lat: plat + (next[1] - plat) * f, lon: wrapLon(plon + lonDelta(plon, next[2]) * f), status: 'interpolated', basedOn: pt, ageSeconds: age / 1000 };
  }
  return { lat: plat, lon: plon, status: age > gapMs ? 'stale' : 'last-known', basedOn: pt, ageSeconds: age / 1000 };
}

/**
 * Trail up to t as [lon, lat] coordinates (map order), ending at the current position.
 * Longitudes are unwrapped (each step takes the shortest way round, so values may leave [-180, 180]):
 * the map renderer then draws an antimeridian crossing as a short segment, not a line across the globe.
 */
export function trailUntil(points: Point[], t: number, current: PositionAt | null, windowMs?: number): [number, number][] {
  const i = lastIndexAtOrBefore(points, t);
  if (i < 0) return [];
  const startT = windowMs ? t - windowMs : -Infinity;
  const coords: [number, number][] = [];
  const push = (lon: number, lat: number) => {
    const prev = coords[coords.length - 1];
    coords.push([prev ? prev[0] + lonDelta(prev[0], lon) : lon, lat]);
  };
  for (let k = 0; k <= i; k++) if (points[k][0] >= startT) push(points[k][2], points[k][1]);
  if (current && current.status === 'interpolated') push(current.lon, current.lat);
  return coords;
}

export const SPEEDS = [1, 10, 60, 300, 1800] as const;
