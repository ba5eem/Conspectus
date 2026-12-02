/**
 * Geodesy and import helpers for the map tools (S24). Dependency-free and pure, so they run in the
 * browser and in unit tests. Distances use the haversine formula on a 6 371 008.8 m sphere; areas use
 * the spherical polygon formula on the same sphere (error well under 1 % at event scales).
 */
export type LonLat = [number, number];
const R = 6_371_008.8;
const rad = (d: number) => (d * Math.PI) / 180;

export function distanceM(a: LonLat, b: LonLat): number {
  const dLat = rad(b[1] - a[1]), dLon = rad(b[0] - a[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}
export const pathLengthM = (pts: LonLat[]) => pts.slice(1).reduce((s, p, i) => s + distanceM(pts[i], p), 0);

/** Area of a simple polygon ring (closed or open) in m². */
export function areaM2(ring: LonLat[]): number {
  const pts = ring.length > 1 && ring[0][0] === ring.at(-1)![0] && ring[0][1] === ring.at(-1)![1] ? ring.slice(0, -1) : ring;
  if (pts.length < 3) return 0;
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const [l1, p1] = pts[i], [l2, p2] = pts[(i + 1) % pts.length];
    s += rad(l2 - l1) * (2 + Math.sin(rad(p1)) + Math.sin(rad(p2)));
  }
  return Math.abs((s * R * R) / 2);
}

/** Destination point from a start, bearing (degrees) and distance (metres). */
export function destination(p: LonLat, bearingDeg: number, m: number): LonLat {
  const d = m / R, b = rad(bearingDeg), la = rad(p[1]), lo = rad(p[0]);
  const la2 = Math.asin(Math.sin(la) * Math.cos(d) + Math.cos(la) * Math.sin(d) * Math.cos(b));
  const lo2 = lo + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(la), Math.cos(d) - Math.sin(la) * Math.sin(la2));
  return [((lo2 * 180) / Math.PI + 540) % 360 - 180, (la2 * 180) / Math.PI];
}
/** Closed polygon ring approximating a circle (geofences are polygons). */
export function circleRing(center: LonLat, radiusM: number, steps = 64): LonLat[] {
  const ring = Array.from({ length: steps }, (_, i) => destination(center, (360 * i) / steps, radiusM));
  return [...ring, ring[0]].map(([x, y]) => [Number(x.toFixed(7)), Number(y.toFixed(7))] as LonLat);
}
/** Closed axis-aligned rectangle from two opposite corners. */
export function rectangleRing(a: LonLat, b: LonLat): LonLat[] {
  const [w, e] = [Math.min(a[0], b[0]), Math.max(a[0], b[0])], [s, n] = [Math.min(a[1], b[1]), Math.max(a[1], b[1])];
  return [[w, s], [e, s], [e, n], [w, n], [w, s]];
}
export function formatDistance(m: number): string { return m < 1000 ? `${m.toFixed(m < 10 ? 1 : 0)} m` : `${(m / 1000).toFixed(m < 10_000 ? 2 : 1)} km`; }
export function formatArea(m2: number): string { return m2 < 10_000 ? `${Math.round(m2)} m²` : m2 < 1_000_000 ? `${(m2 / 10_000).toFixed(2)} ha` : `${(m2 / 1_000_000).toFixed(2)} km²`; }

// ---- Imports ----
export interface ImportedFeature { type: 'Feature'; geometry: { type: string; coordinates: any }; properties: { name: string } }
export interface ImportResult { features: ImportedFeature[]; warnings: string[] }
export const MAX_IMPORT_BYTES = 2 * 1024 * 1024;
const GEOMS = new Set(['Point', 'LineString', 'Polygon', 'MultiPoint', 'MultiLineString', 'MultiPolygon']);

/** GeoJSON FeatureCollection, Feature or bare geometry → features (GeometryCollection flattened). */
export function parseGeoJson(text: string): ImportResult {
  if (text.length > MAX_IMPORT_BYTES) throw new Error(`file is larger than ${MAX_IMPORT_BYTES / 1048576} MiB`);
  let doc: any;
  try { doc = JSON.parse(text); } catch { throw new Error('not valid JSON'); }
  const warnings: string[] = [];
  const out: ImportedFeature[] = [];
  const add = (g: any, name: string) => {
    if (!g || typeof g !== 'object') return;
    if (g.type === 'GeometryCollection') { (g.geometries ?? []).forEach((x: any, i: number) => add(x, `${name} ${i + 1}`)); return; }
    if (!GEOMS.has(g.type) || !Array.isArray(g.coordinates)) { warnings.push(`${name}: unsupported geometry ${g?.type}`); return; }
    out.push({ type: 'Feature', geometry: { type: g.type, coordinates: g.coordinates }, properties: { name } });
  };
  const nameOf = (f: any, i: number) => String(f?.properties?.name ?? f?.properties?.title ?? f?.id ?? `Feature ${i + 1}`).slice(0, 120);
  if (doc?.type === 'FeatureCollection' && Array.isArray(doc.features)) doc.features.forEach((f: any, i: number) => add(f?.geometry, nameOf(f, i)));
  else if (doc?.type === 'Feature') add(doc.geometry, nameOf(doc, 0));
  else if (doc?.type) add(doc, 'Imported geometry');
  else throw new Error('not GeoJSON (expected a FeatureCollection, Feature or geometry)');
  if (!out.length) throw new Error('no supported geometries found');
  return { features: out, warnings };
}

/** KML (Placemarks with Point, LineString, Polygon, MultiGeometry) → features. No external entities. */
export function parseKml(text: string): ImportResult {
  if (text.length > MAX_IMPORT_BYTES) throw new Error(`file is larger than ${MAX_IMPORT_BYTES / 1048576} MiB`);
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw new Error('KML with DOCTYPE or entity declarations is not accepted');
  if (!/<kml[\s>]/i.test(text)) throw new Error('not KML (no <kml> root)');
  const clean = text.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, x) => x.replace(/</g, '&lt;'));
  const coords = (s: string): LonLat[] => s.trim().split(/\s+/).filter(Boolean).map((t) => {
    const [x, y] = t.split(',').map(Number);
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error(`bad coordinate "${t.slice(0, 40)}"`);
    return [x, y] as LonLat;
  });
  const tag = (s: string, name: string) => [...s.matchAll(new RegExp(`<(?:\\w+:)?${name}[^>]*>([\\s\\S]*?)</(?:\\w+:)?${name}>`, 'gi'))].map((m) => m[1]);
  const warnings: string[] = [];
  const out: ImportedFeature[] = [];
  tag(clean, 'Placemark').forEach((pm, i) => {
    const name = (tag(pm, 'name')[0] ?? `Placemark ${i + 1}`).replace(/<[^>]+>/g, '').trim().slice(0, 120) || `Placemark ${i + 1}`;
    const geoms: ImportedFeature['geometry'][] = [];
    for (const p of tag(pm, 'Point')) geoms.push({ type: 'Point', coordinates: coords(tag(p, 'coordinates')[0] ?? '')[0] });
    for (const l of tag(pm, 'LineString')) geoms.push({ type: 'LineString', coordinates: coords(tag(l, 'coordinates')[0] ?? '') });
    for (const poly of tag(pm, 'Polygon')) {
      const outer = tag(tag(poly, 'outerBoundaryIs')[0] ?? '', 'coordinates')[0];
      if (!outer) { warnings.push(`${name}: polygon without an outer boundary`); continue; }
      const inner = tag(poly, 'innerBoundaryIs').map((b) => coords(tag(b, 'coordinates')[0] ?? ''));
      geoms.push({ type: 'Polygon', coordinates: [coords(outer), ...inner] });
    }
    if (!geoms.length) { warnings.push(`${name}: no supported geometry`); return; }
    geoms.forEach((g, j) => out.push({ type: 'Feature', geometry: g, properties: { name: geoms.length > 1 ? `${name} ${j + 1}` : name } }));
  });
  if (!out.length) throw new Error('no placemarks with supported geometry found');
  return { features: out, warnings };
}

export function parseImport(fileName: string, text: string): ImportResult {
  return /\.kml$/i.test(fileName) || /^\s*<\?xml|^\s*<kml/i.test(text) ? parseKml(text) : parseGeoJson(text);
}
