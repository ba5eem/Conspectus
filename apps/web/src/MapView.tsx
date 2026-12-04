import { useEffect, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { MapProviders } from '#shared/mapproviders.ts';
import { relative } from './api';

/**
 * MapLibre map used by every map in the app. The original props (devices, geofences, draft drawing,
 * playback trails, heat, fitBounds) are unchanged; S24 adds base-style switching (streets, light,
 * dark, satellite when configured), a plain-grid fallback when tiles fail, clustering, per-device
 * icons and colours, altitude columns in 3D, terrain, extra feature layers (markers, waypoints,
 * imported overlays), layer visibility and access to the map instance for tools.
 */
export const MAP_STYLE = 'https://tiles.openfreemap.org/styles/liberty';
const empty: maplibregl.GeoJSONSourceSpecification['data'] = { type: 'FeatureCollection', features: [] };
export const ICONS = ['circle', 'triangle', 'square', 'diamond', 'star'] as const;

/** Basemap of last resort: works with no network access to tile providers. */
const FALLBACK_STYLE: maplibregl.StyleSpecification = {
  version: 8, glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf', sources: {},
  layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#e9edf2' } }],
};
function graticule(): any {
  const f: any[] = [];
  for (let lon = -180; lon <= 180; lon += 1) f.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: [[lon, -85], [lon, 85]] }, properties: { major: lon % 10 === 0 } });
  for (let lat = -80; lat <= 80; lat += 1) f.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: [[-180, lat], [180, lat]] }, properties: { major: lat % 10 === 0 } });
  return { type: 'FeatureCollection', features: f };
}

/** SDF shape masks so one image per shape can take any colour (icon-color). */
function shapeImage(kind: (typeof ICONS)[number]): ImageData {
  const n = 32, c = document.createElement('canvas');
  c.width = c.height = n;
  const g = c.getContext('2d')!;
  g.fillStyle = '#000';
  g.beginPath();
  if (kind === 'circle') g.arc(16, 16, 11, 0, Math.PI * 2);
  if (kind === 'square') g.rect(6, 6, 20, 20);
  if (kind === 'triangle') { g.moveTo(16, 4); g.lineTo(28, 27); g.lineTo(4, 27); g.closePath(); }
  if (kind === 'diamond') { g.moveTo(16, 3); g.lineTo(29, 16); g.lineTo(16, 29); g.lineTo(3, 16); g.closePath(); }
  if (kind === 'star') for (let i = 0; i < 10; i++) { const r = i % 2 ? 6 : 13, a = (i * Math.PI) / 5 - Math.PI / 2; const x = 16 + r * Math.cos(a), y = 16 + r * Math.sin(a); i ? g.lineTo(x, y) : g.moveTo(x, y); }
  g.fill();
  return g.getImageData(0, 0, n, n);
}

/** Small square around a point (metres) for altitude columns. */
function square(lon: number, lat: number, m: number): [number, number][] {
  const dLat = m / 111_320, dLon = m / (111_320 * Math.cos((lat * Math.PI) / 180));
  return [[lon - dLon, lat - dLat], [lon + dLon, lat - dLat], [lon + dLon, lat + dLat], [lon - dLon, lat + dLat], [lon - dLon, lat - dLat]];
}

export interface MapLayers { devices?: boolean; labels?: boolean; geofences?: boolean; features?: boolean; trails?: boolean }

interface Props {
  center: { lat: number; lon: number; zoom: number };
  devices: any[];
  geofences: any[];
  selected: string | null;
  onSelect: (id: string) => void;
  drawing: boolean;
  draft: [number, number][];
  onDraftPoint: (p: [number, number]) => void;
  /** Playback (ADR 0012): recorded positions are drawn in amber with trails, never like live ones. */
  variant?: 'live' | 'playback';
  trails?: { deviceId: string; coords: [number, number][] }[];
  /** Analytics heat grid: [lat, lon, count] cell centres. */
  heat?: [number, number, number][];
  /** [west, south, east, north]: fit the view once loaded. */
  fitBounds?: [number, number, number, number];
  // ---- S24 ----
  providers?: MapProviders | null;
  baseStyle?: string;            // 'streets' | 'light' | 'dark' | 'satellite'
  cluster?: boolean;
  altitude3d?: boolean;          // columns from the ground to each device's altitude
  terrain?: boolean;             // 3D terrain (when an elevation provider is configured)
  features?: any[];              // map features: markers, waypoint routes, imported overlays (GeoJSON Features)
  layers?: MapLayers;
  onMap?: (m: maplibregl.Map | null) => void;
  onBasemapStatus?: (s: 'ok' | 'fallback') => void;
  /** Fit to device positions once, when they first appear (live maps). */
  autoFit?: boolean;
  /** Pop-up with the device's details when it is clicked (issue #24); field labels and units from the schema. */
  popup?: boolean;
  fieldInfo?: Record<string, { label?: string; unit?: string; warningMin?: number; warningMax?: number; visualization?: string }>;
  /** When set (and `popup` is on), clicking a geofence or map feature offers to delete it. Ids come from the shapes' `id` property. */
  onDeleteShape?: (s: Shape) => Promise<void>;
}

export interface Shape { kind: 'geofence' | 'feature'; id: string; name: string }

/** Pop-up for a clicked geofence, marker, route or overlay: its name and, for editors, a two-step Delete. */
function shapePopupContent(s: Shape, onDelete: Props['onDeleteShape'], close: () => void): HTMLElement {
  const el = (tag: string, cls?: string, text?: string) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const root = el('div', 'device-popup shape-popup');
  root.setAttribute('data-testid', 'shape-popup');
  const head = el('div', 'dp-head');
  head.append(el('strong', '', s.name || (s.kind === 'geofence' ? 'Geofence' : 'Map feature')));
  root.append(head, el('div', 'dp-sub', s.kind === 'geofence' ? 'Geofence' : 'Marker, route or overlay'));
  if (onDelete) {
    const btn = el('button', 'small-btn danger-btn', 'Delete') as HTMLButtonElement;
    btn.type = 'button';
    btn.setAttribute('data-testid', 'shape-delete');
    const note = el('div', 'dp-sub');
    let armed = false;
    btn.onclick = async () => {
      if (!armed) { armed = true; btn.textContent = 'Delete for good?'; note.textContent = 'Click again to delete. This cannot be undone.'; return; }
      btn.disabled = true; btn.textContent = 'Deleting…';
      try { await onDelete(s); close(); } catch (e) { btn.disabled = false; armed = false; btn.textContent = 'Delete'; note.textContent = e instanceof Error ? e.message : 'Could not delete.'; }
    };
    const row = el('div', 'shape-actions'); row.append(btn);
    root.append(row, note);
  }
  return root;
}

const HIDDEN_FIELDS = new Set(['message_id', 'device_id', 'timestamp', 'latitude', 'longitude', 'lat', 'lon', 'lng']);

/** Device pop-up content, built with DOM text nodes (device names and values are untrusted). */
function popupContent(d: any, info: Props['fieldInfo'] = {}): HTMLElement {
  const el = (tag: string, cls?: string, text?: string) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const root = el('div', 'device-popup');
  root.setAttribute('data-testid', 'device-popup');
  const head = el('div', 'dp-head');
  head.append(el('strong', '', d.deviceId));
  const status = d.revoked ? 'revoked' : d.online ? 'online' : 'offline';
  head.append(el('span', `dp-status ${status}`, status));
  root.append(head);
  const sub = [d.name, d.simulated ? 'simulated' : '', d.lastMeasuredAt ? `measured ${relative(d.lastMeasuredAt)}` : ''].filter(Boolean).join(' · ');
  if (sub) root.append(el('div', 'dp-sub', sub));
  const rows = Object.entries(d.values ?? {}).filter(([k, v]) => !HIDDEN_FIELDS.has(k) && info?.[k]?.visualization !== 'none' && v !== null && typeof v !== 'object').slice(0, 6);
  if (rows.length) {
    const t = el('dl', 'dp-values');
    for (const [k, v] of rows) {
      const f = info?.[k];
      const warn = typeof v === 'number' && f && ((f.warningMax !== undefined && v > f.warningMax) || (f.warningMin !== undefined && v < f.warningMin));
      const shown = typeof v === 'number' ? `${Number.isInteger(v) ? v : v.toFixed(Math.abs(v) < 10 ? 2 : 1)}${f?.unit ? ` ${f.unit}` : ''}` : String(v);
      const row = el('div', warn ? 'warn' : '');
      row.append(el('dt', '', f?.label ?? k), el('dd', '', `${shown}${warn ? ' ⚠' : ''}`));
      t.append(row);
    }
    root.append(t);
  }
  if (d.position) root.append(el('div', 'dp-pos', `${d.position.lat.toFixed(5)}, ${d.position.lon.toFixed(5)}${d.position.source && d.position.source !== 'measured' ? ` (${d.position.source})` : ''}`));
  return root;
}

export function MapView(p: Props) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<maplibregl.Map | null>(null);
  const [loaded, setLoaded] = useState(0); // increments on every (re)installed style
  const cb = useRef(p);
  cb.current = p;
  const fitted = useRef(false);
  const styleKey = useRef<string>('');
  const pop = useRef<{ id: string; popup: maplibregl.Popup } | null>(null);
  const showPopup = (id: string) => {
    const m = map.current, d = cb.current.devices.find((x) => x.deviceId === id);
    if (!m || !cb.current.popup || !d?.position) return;
    pop.current?.popup.remove();
    const popup = new maplibregl.Popup({ closeButton: true, closeOnClick: true, offset: 14, maxWidth: '260px', className: 'cx-popup' })
      .setLngLat([d.position.lon, d.position.lat]).setDOMContent(popupContent(d, cb.current.fieldInfo)).addTo(m);
    popup.on('close', () => { if (pop.current?.popup === popup) pop.current = null; });
    pop.current = { id, popup };
  };

  const styleFor = (id?: string): string | maplibregl.StyleSpecification => {
    const prov = cb.current.providers;
    if (id === 'satellite' && prov?.satellite.available) {
      return { version: 8, glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
        sources: { sat: { type: 'raster', tiles: [prov.satellite.tiles!], tileSize: 256, maxzoom: prov.satellite.maxzoom, attribution: prov.satellite.attribution } },
        layers: [{ id: 'sat', type: 'raster', source: 'sat' }] };
    }
    return prov?.styles.find((s) => s.id === id)?.url ?? prov?.styles[0]?.url ?? MAP_STYLE;
  };

  /** Our sources and layers, re-added after every style change (setStyle drops them). */
  function install(m: maplibregl.Map) {
    const P = cb.current;
    // Labels readable on the basemap: light text on dark and satellite styles.
    const darkBase = P.baseStyle === 'satellite' || !!P.providers?.styles.find((st) => st.id === P.baseStyle)?.dark;
    const ink = darkBase ? '#e6edf7' : '#0f172a', halo = darkBase ? '#0b1220' : '#ffffff';
    for (const k of ICONS) if (!m.hasImage(`shape-${k}`)) m.addImage(`shape-${k}`, shapeImage(k), { sdf: true });
    const fallback = !!(m as any).__cxFallback;
    if (fallback) {
      m.addSource('graticule', { type: 'geojson', data: graticule() });
      m.addLayer({ id: 'graticule', type: 'line', source: 'graticule', paint: { 'line-color': '#b8c2cf', 'line-width': ['case', ['get', 'major'], 1, 0.4] } });
    }
    m.addSource('fences', { type: 'geojson', data: empty });
    m.addSource('features', { type: 'geojson', data: empty });
    m.addSource('draft', { type: 'geojson', data: empty });
    m.addSource('devices', { type: 'geojson', data: empty, cluster: !!P.cluster, clusterRadius: 40, clusterMaxZoom: 16 });
    m.addSource('stems', { type: 'geojson', data: empty });
    m.addSource('trails', { type: 'geojson', data: empty });
    m.addSource('heat', { type: 'geojson', data: empty });
    m.addLayer({ id: 'heat', type: 'heatmap', source: 'heat', paint: {
      'heatmap-weight': ['interpolate', ['linear'], ['get', 'w'], 0, 0, 1, 1], 'heatmap-radius': 22, 'heatmap-opacity': 0.75,
      'heatmap-color': ['interpolate', ['linear'], ['heatmap-density'], 0, 'rgba(42,120,214,0)', 0.3, '#9ec5f0', 0.6, '#2a78d6', 1, '#0d3a75'],
    } });
    m.addLayer({ id: 'fences-fill', type: 'fill', source: 'fences', paint: { 'fill-color': '#2dd4bf', 'fill-opacity': ['case', ['get', 'active'], 0.12, 0.04] } });
    m.addLayer({ id: 'fences-line', type: 'line', source: 'fences', paint: { 'line-color': '#14b8a6', 'line-width': 2, 'line-dasharray': [2, 1] } });
    m.addLayer({ id: 'features-fill', type: 'fill', source: 'features', filter: ['==', '$type', 'Polygon'], paint: { 'fill-color': ['coalesce', ['get', 'color'], '#6250d6'], 'fill-opacity': 0.12 } });
    m.addLayer({ id: 'features-line', type: 'line', source: 'features', filter: ['in', '$type', 'LineString', 'Polygon'],
      paint: { 'line-color': ['coalesce', ['get', 'color'], '#6250d6'], 'line-width': ['case', ['==', ['get', 'kind'], 'waypoints'], 3, 1.5], 'line-dasharray': ['case', ['==', ['get', 'kind'], 'waypoints'], ['literal', [1, 0]], ['literal', [3, 2]]] } });
    m.addLayer({ id: 'features-point', type: 'symbol', source: 'features', filter: ['==', '$type', 'Point'],
      layout: { 'icon-image': ['concat', 'shape-', ['coalesce', ['get', 'icon'], 'diamond']], 'icon-size': 0.55, 'icon-allow-overlap': true,
        'text-field': ['coalesce', ['get', 'name'], ''], 'text-size': 11, 'text-offset': [0, 1.2], 'text-anchor': 'top', 'text-font': ['Noto Sans Regular'], 'text-optional': true },
      paint: { 'icon-color': ['coalesce', ['get', 'color'], '#6250d6'], 'icon-halo-color': '#ffffff', 'icon-halo-width': 1.5, 'text-color': darkBase ? '#ddd6fe' : '#1e1b4b', 'text-halo-color': halo, 'text-halo-width': 1.5 } });
    m.addLayer({ id: 'draft-fill', type: 'fill', source: 'draft', filter: ['==', '$type', 'Polygon'], paint: { 'fill-color': '#f59e0b', 'fill-opacity': 0.12 } });
    m.addLayer({ id: 'draft-line', type: 'line', source: 'draft', filter: ['in', '$type', 'LineString', 'Polygon'], paint: { 'line-color': '#f59e0b', 'line-width': 2 } });
    m.addLayer({ id: 'draft-pts', type: 'circle', source: 'draft', filter: ['==', '$type', 'Point'], paint: { 'circle-radius': 4, 'circle-color': '#f59e0b' } });
    m.addLayer({ id: 'stems', type: 'fill-extrusion', source: 'stems', paint: {
      'fill-extrusion-color': ['coalesce', ['get', 'color'], '#2a78d6'], 'fill-extrusion-height': ['get', 'alt'], 'fill-extrusion-base': 0, 'fill-extrusion-opacity': 0.8 } });
    m.addLayer({ id: 'trails', type: 'line', source: 'trails', layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': P.variant === 'playback' ? '#d97706' : '#2a78d6', 'line-width': ['case', ['get', 'selected'], 4, 2.5], 'line-opacity': 0.75 } });
    // Clusters (when enabled): count bubbles; clicking zooms in.
    m.addLayer({ id: 'clusters', type: 'circle', source: 'devices', filter: ['has', 'point_count'],
      paint: { 'circle-color': '#0f766e', 'circle-opacity': 0.85, 'circle-radius': ['step', ['get', 'point_count'], 14, 10, 18, 30, 24], 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 } });
    m.addLayer({ id: 'cluster-count', type: 'symbol', source: 'devices', filter: ['has', 'point_count'],
      layout: { 'text-field': ['get', 'point_count_abbreviated'], 'text-size': 12, 'text-font': ['Noto Sans Bold'] }, paint: { 'text-color': '#fff' } });
    const unclustered: any = ['!', ['has', 'point_count']];
    m.addLayer({ id: 'devices-halo', type: 'circle', source: 'devices', filter: unclustered, paint: {
      'circle-radius': ['case', ['get', 'selected'], 16, 11],
      'circle-color': ['case', ['get', 'playback'], '#f59e0b', ['get', 'online'], '#2dd4bf', '#94a3b8'],
      'circle-opacity': ['case', ['==', ['get', 'status'], 'stale'], 0.08, 0.25] } });
    const colorExpr: any = ['case', ['get', 'playback'], ['case', ['==', ['get', 'status'], 'measured'], '#d97706', '#fde68a'],
      ['!=', ['get', 'color'], ''], ['get', 'color'], ['==', ['get', 'source'], 'manual'], '#a78bfa', ['get', 'online'], '#14b8a6', '#94a3b8'];
    m.addLayer({ id: 'devices', type: 'symbol', source: 'devices', filter: unclustered,
      layout: { 'icon-image': ['concat', 'shape-', ['get', 'icon']], 'icon-size': ['case', ['get', 'selected'], 0.62, 0.5], 'icon-allow-overlap': true, 'icon-ignore-placement': true },
      paint: { 'icon-color': colorExpr, 'icon-halo-color': '#0b1220', 'icon-halo-width': 1.4,
        'icon-opacity': ['case', ['==', ['get', 'status'], 'stale'], 0.4, 1] } });
    m.addLayer({ id: 'devices-label', type: 'symbol', source: 'devices', filter: unclustered,
      layout: { 'text-field': ['case', ['has', 'alt'], ['concat', ['get', 'deviceId'], ' · ', ['to-string', ['get', 'alt']], ' m'], ['get', 'deviceId']],
        'text-size': 11, 'text-offset': [0, 1.4], 'text-anchor': 'top', 'text-font': ['Noto Sans Regular'], 'text-optional': true },
      paint: { 'text-color': ink, 'text-halo-color': halo, 'text-halo-width': 1.5 } });
    applyTerrain(m);
  }

  const OUR_LAYERS = ['graticule', 'heat', 'fences-fill', 'fences-line', 'features-fill', 'features-line', 'features-point', 'draft-fill', 'draft-line', 'draft-pts',
    'stems', 'trails', 'clusters', 'cluster-count', 'devices-halo', 'devices', 'devices-label', 'hillshade'];
  const OUR_SOURCES = ['graticule', 'fences', 'features', 'draft', 'devices', 'stems', 'trails', 'heat', 'dem'];
  function uninstall(m: maplibregl.Map) {
    try { m.setTerrain(null); } catch { /* none */ }
    for (const id of OUR_LAYERS) if (m.getLayer(id)) m.removeLayer(id);
    for (const id of OUR_SOURCES) if (m.getSource(id)) m.removeSource(id);
  }

  function applyTerrain(m: maplibregl.Map) {
    const prov = cb.current.providers;
    const want = !!cb.current.terrain && !!prov?.terrain.available;
    try {
      if (want) {
        if (!m.getSource('dem')) m.addSource('dem', { type: 'raster-dem', tiles: [prov!.terrain.tiles!], tileSize: 256, encoding: prov!.terrain.encoding, maxzoom: prov!.terrain.maxzoom, attribution: prov!.terrain.attribution });
        if (!m.getLayer('hillshade')) m.addLayer({ id: 'hillshade', type: 'hillshade', source: 'dem', paint: { 'hillshade-exaggeration': 0.35 } }, 'fences-fill');
        m.setTerrain({ source: 'dem', exaggeration: 1.3 });
      } else {
        m.setTerrain(null);
        if (m.getLayer('hillshade')) m.removeLayer('hillshade');
      }
    } catch { /* style not ready: retried on the next change */ }
  }

  // Create the map once.
  useEffect(() => {
    const initial = styleFor(p.baseStyle);
    const m = new maplibregl.Map({ container: el.current!, style: initial, center: [p.center.lon, p.center.lat], zoom: p.center.zoom, attributionControl: { compact: true }, maxPitch: 75 });
    styleKey.current = JSON.stringify(initial);
    m.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');
    m.addControl(new maplibregl.ScaleControl({}), 'bottom-left');
    let firstStyle = true;
    m.on('style.load', () => { install(m); setLoaded((n) => n + 1); if (firstStyle) { firstStyle = false; cb.current.onBasemapStatus?.((m as any).__cxFallback ? 'fallback' : 'ok'); } });
    // Basemap failure (style or tiles unreachable): switch to the offline grid once, keep all data layers.
    let failures = 0;
    m.on('error', (e: any) => {
      const fromBasemap = !e.sourceId || !['fences', 'features', 'draft', 'devices', 'stems', 'trails', 'heat', 'dem', 'graticule'].includes(e.sourceId);
      if (!fromBasemap || (m as any).__cxFallback) return;
      if (++failures >= (m.isStyleLoaded() ? 3 : 1)) {
        (m as any).__cxFallback = true;
        m.setStyle(FALLBACK_STYLE);
        cb.current.onBasemapStatus?.('fallback');
      }
    });
    m.on('click', 'devices', (e) => {
      const id = e.features?.[0]?.properties?.deviceId;
      if (!id || cb.current.drawing) return;
      cb.current.onSelect(id);
      // The map's own click (closeOnClick) fires after layer clicks; open on the next frame so it isn't closed at once.
      requestAnimationFrame(() => showPopup(id));
    });
    m.on('click', 'clusters', async (e) => {
      const f = e.features?.[0]; if (!f) return;
      const zoom = await (m.getSource('devices') as maplibregl.GeoJSONSource).getClusterExpansionZoom(f.properties!.cluster_id);
      m.easeTo({ center: (f.geometry as any).coordinates, zoom });
    });
    // Geofences and map features: a pop-up with the name and (for editors) Delete. Devices on top win the click.
    const SHAPES = ['fences-fill', 'fences-line', 'features-fill', 'features-line', 'features-point'];
    let shapeClickAt = -1;
    for (const l of SHAPES) m.on('click', l, (e) => {
      if (!cb.current.popup || cb.current.drawing || (m as any).__cxToolDraft || shapeClickAt === e.originalEvent.timeStamp) return;
      shapeClickAt = e.originalEvent.timeStamp; // one pop-up per click, even where layers overlap
      const onTop = m.queryRenderedFeatures(e.point, { layers: ['devices', 'clusters'].filter((x) => m.getLayer(x)) });
      if (onTop.length) return;
      const f = e.features?.[0]; const id = f?.properties?.id;
      if (!f || !id) return;
      const shape: Shape = { kind: l.startsWith('fences') ? 'geofence' : 'feature', id: String(id), name: String(f.properties?.name ?? '') };
      requestAnimationFrame(() => {
        pop.current?.popup.remove();
        const popup = new maplibregl.Popup({ closeButton: true, closeOnClick: true, offset: 8, maxWidth: '260px', className: 'cx-popup' }).setLngLat(e.lngLat);
        popup.setDOMContent(shapePopupContent(shape, cb.current.onDeleteShape, () => popup.remove())).addTo(m);
        popup.on('close', () => { if (pop.current?.popup === popup) pop.current = null; });
        pop.current = { id: `shape:${shape.id}`, popup };
      });
    });
    for (const l of [...SHAPES]) {
      m.on('mouseenter', l, () => { if (cb.current.popup && !cb.current.drawing && !(m as any).__cxToolDraft) m.getCanvas().style.cursor = 'pointer'; });
      m.on('mouseleave', l, () => { if (!cb.current.drawing && !(m as any).__cxToolDraft) m.getCanvas().style.cursor = ''; });
    }
    for (const l of ['devices', 'clusters']) {
      m.on('mouseenter', l, () => { if (!cb.current.drawing) m.getCanvas().style.cursor = 'pointer'; });
      m.on('mouseleave', l, () => { if (!cb.current.drawing) m.getCanvas().style.cursor = ''; });
    }
    m.on('click', (e) => { if (cb.current.drawing) cb.current.onDraftPoint([e.lngLat.lng, e.lngLat.lat]); });
    map.current = m;
    p.onMap?.(m);
    return () => { map.current = null; p.onMap?.(null); m.remove(); };
  }, []);

  // Selecting a device (on the map or in a list) opens its pop-up; clearing the selection closes it.
  useEffect(() => {
    if (!p.popup || !loaded) return;
    if (p.selected) showPopup(p.selected);
    else if (!pop.current?.id.startsWith('shape:')) { pop.current?.popup.remove(); pop.current = null; }
  }, [p.selected, loaded]);

  // Base style changes (a new style drops our layers; 'style.load' reinstalls them).
  useEffect(() => {
    const m = map.current;
    // Compare the resolved style, not the key: providers may arrive after the map was created.
    const style = styleFor(p.baseStyle ?? 'streets');
    const key = JSON.stringify(style);
    if (!m || key === styleKey.current) return;
    styleKey.current = key;
    (m as any).__cxFallback = false;
    m.setStyle(style);
  }, [p.baseStyle, p.providers]);

  // Clustering needs a new source.
  useEffect(() => {
    const m = map.current;
    if (!m || !loaded) return;
    const src: any = m.getSource('devices');
    if (!src || !!src._options?.cluster === !!p.cluster) return;
    uninstall(m); install(m); setLoaded((n) => n + 1); // the cluster option is fixed per source
  }, [p.cluster]);

  useEffect(() => { const m = map.current; if (m && loaded) applyTerrain(m); }, [p.terrain, loaded, p.providers]);
  useEffect(() => { const m = map.current; if (m && loaded && (p.altitude3d || p.terrain) && m.getPitch() < 30) m.easeTo({ pitch: 55, duration: 600 }); }, [p.altitude3d, p.terrain]);

  useEffect(() => {
    const m = map.current;
    if (!loaded || !m) return;
    const pts = p.devices.filter((d) => d.position);
    const altField = (d: any) => (typeof d.altitude === 'number' ? d.altitude : undefined);
    (m.getSource('devices') as maplibregl.GeoJSONSource)?.setData({
      type: 'FeatureCollection',
      features: pts.map((d) => ({
        type: 'Feature', geometry: { type: 'Point', coordinates: [d.position.lon, d.position.lat] },
        properties: { deviceId: d.deviceId, online: d.online, source: d.position.source, selected: d.deviceId === p.selected,
          playback: p.variant === 'playback', status: d.status ?? 'measured', color: d.color ?? '', icon: ICONS.includes(d.icon) ? d.icon : 'circle',
          ...(altField(d) !== undefined ? { alt: Math.round(altField(d)!) } : {}) },
      })),
    });
    (m.getSource('stems') as maplibregl.GeoJSONSource)?.setData({
      type: 'FeatureCollection',
      features: p.altitude3d ? pts.filter((d) => altField(d) !== undefined).map((d) => ({
        type: 'Feature', geometry: { type: 'Polygon', coordinates: [square(d.position.lon, d.position.lat, 2.5)] }, properties: { alt: Math.max(0.5, altField(d)!), color: d.color || '#2a78d6' },
      })) : [],
    });
    // Keep an open pop-up on its (moving) device with fresh values.
    const open = pop.current;
    if (open && !open.id.startsWith('shape:')) {
      const d = pts.find((x) => x.deviceId === open.id);
      if (d) open.popup.setLngLat([d.position.lon, d.position.lat]).setDOMContent(popupContent(d, p.fieldInfo));
      else { open.popup.remove(); pop.current = null; }
    }
    if (p.autoFit && !fitted.current && pts.length) {
      fitted.current = true;
      fitTo(m, pts.map((d) => [d.position.lon, d.position.lat]));
    }
  }, [loaded, p.devices, p.selected, p.variant, p.altitude3d]);

  useEffect(() => {
    const m = map.current;
    if (!loaded || !m) return;
    const max = Math.max(1, ...(p.heat ?? []).map((c) => c[2]));
    (m.getSource('heat') as maplibregl.GeoJSONSource)?.setData({
      type: 'FeatureCollection',
      features: (p.heat ?? []).map(([lat, lon, n]) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] }, properties: { w: n / max } })),
    });
    if (p.fitBounds) {
      const [w, s, e, n] = p.fitBounds;
      m.fitBounds([[w, s], [e, n]], { padding: 30, maxZoom: 17, duration: 0 });
    }
  }, [loaded, p.heat, p.fitBounds]);

  useEffect(() => {
    const m = map.current;
    if (!loaded || !m) return;
    (m.getSource('trails') as maplibregl.GeoJSONSource)?.setData({
      type: 'FeatureCollection',
      features: (p.trails ?? []).filter((t) => t.coords.length > 1).map((t) => ({
        type: 'Feature', geometry: { type: 'LineString', coordinates: t.coords }, properties: { deviceId: t.deviceId, selected: t.deviceId === p.selected },
      })),
    });
  }, [loaded, p.trails, p.selected]);

  useEffect(() => {
    const m = map.current;
    if (!loaded || !m) return;
    (m.getSource('fences') as maplibregl.GeoJSONSource)?.setData({
      type: 'FeatureCollection', features: p.geofences.map((g) => ({ type: 'Feature', geometry: g.geometry, properties: { id: g.id, name: g.name, active: g.active !== false } })),
    });
  }, [loaded, p.geofences]);

  useEffect(() => {
    const m = map.current;
    if (!loaded || !m) return;
    (m.getSource('features') as maplibregl.GeoJSONSource)?.setData({ type: 'FeatureCollection', features: p.features ?? [] });
  }, [loaded, p.features]);

  // Draft drawing (polygon points by default; tools may pass any GeoJSON via the map instance instead).
  useEffect(() => {
    const m = map.current;
    if (!loaded || !m) return;
    const pts = p.draft.map((c) => ({ type: 'Feature' as const, geometry: { type: 'Point' as const, coordinates: c }, properties: {} }));
    const line = p.draft.length > 1 ? [{ type: 'Feature' as const, geometry: { type: 'LineString' as const, coordinates: [...p.draft, p.draft[0]] }, properties: {} }] : [];
    if (!(m as any).__cxToolDraft) (m.getSource('draft') as maplibregl.GeoJSONSource)?.setData({ type: 'FeatureCollection', features: [...pts, ...line] });
    m.getCanvas().style.cursor = p.drawing ? 'crosshair' : '';
  }, [loaded, p.draft, p.drawing]);

  // Layer visibility.
  useEffect(() => {
    const m = map.current;
    if (!loaded || !m) return;
    const L = { devices: true, labels: true, geofences: true, features: true, trails: true, ...(p.layers ?? {}) };
    const vis = (on: boolean) => (on ? 'visible' : 'none');
    const set = (ids: string[], on: boolean) => ids.forEach((id) => m.getLayer(id) && m.setLayoutProperty(id, 'visibility', vis(on)));
    set(['devices', 'devices-halo', 'clusters', 'cluster-count', 'stems'], L.devices);
    set(['devices-label'], L.devices && L.labels);
    set(['fences-fill', 'fences-line'], L.geofences);
    set(['features-fill', 'features-line', 'features-point'], L.features);
    set(['trails'], L.trails);
  }, [loaded, p.layers]);

  return <div ref={el} className="map" data-testid="map" />;
}

/** Fit the view to coordinates (padding for side panels). */
export function fitTo(m: maplibregl.Map, coords: [number, number][]) {
  if (!coords.length) return;
  const b = coords.reduce((acc, c) => acc.extend(c as any), new maplibregl.LngLatBounds(coords[0] as any, coords[0] as any));
  m.fitBounds(b, { padding: 60, maxZoom: 16, duration: 500 });
}
