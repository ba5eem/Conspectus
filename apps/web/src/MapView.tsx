import { useEffect, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';

export const MAP_STYLE = 'https://tiles.openfreemap.org/styles/liberty';
const empty: maplibregl.GeoJSONSourceSpecification['data'] = { type: 'FeatureCollection', features: [] };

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
}

export function MapView(p: Props) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<maplibregl.Map | null>(null);
  const [loaded, setLoaded] = useState(false);
  const cb = useRef(p);
  cb.current = p;

  useEffect(() => {
    const m = new maplibregl.Map({ container: el.current!, style: MAP_STYLE, center: [p.center.lon, p.center.lat], zoom: p.center.zoom, attributionControl: { compact: true } });
    m.addControl(new maplibregl.NavigationControl(), 'top-right');
    m.addControl(new maplibregl.ScaleControl({}), 'bottom-left');
    m.on('load', () => {
      m.addSource('fences', { type: 'geojson', data: empty });
      m.addSource('draft', { type: 'geojson', data: empty });
      m.addSource('devices', { type: 'geojson', data: empty });
      m.addSource('trails', { type: 'geojson', data: empty });
      m.addSource('heat', { type: 'geojson', data: empty });
      m.addLayer({ id: 'heat', type: 'heatmap', source: 'heat', paint: {
        'heatmap-weight': ['interpolate', ['linear'], ['get', 'w'], 0, 0, 1, 1], 'heatmap-radius': 22, 'heatmap-opacity': 0.75,
        'heatmap-color': ['interpolate', ['linear'], ['heatmap-density'], 0, 'rgba(42,120,214,0)', 0.3, '#9ec5f0', 0.6, '#2a78d6', 1, '#0d3a75'],
      } });
      m.addLayer({ id: 'fences-fill', type: 'fill', source: 'fences', paint: { 'fill-color': '#2dd4bf', 'fill-opacity': 0.12 } });
      m.addLayer({ id: 'fences-line', type: 'line', source: 'fences', paint: { 'line-color': '#14b8a6', 'line-width': 2, 'line-dasharray': [2, 1] } });
      m.addLayer({ id: 'draft-line', type: 'line', source: 'draft', paint: { 'line-color': '#f59e0b', 'line-width': 2 } });
      m.addLayer({ id: 'draft-pts', type: 'circle', source: 'draft', filter: ['==', '$type', 'Point'], paint: { 'circle-radius': 4, 'circle-color': '#f59e0b' } });
      m.addLayer({ id: 'trails', type: 'line', source: 'trails', layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#d97706', 'line-width': ['case', ['get', 'selected'], 4, 2.5], 'line-opacity': 0.75 } });
      m.addLayer({
        id: 'devices-halo', type: 'circle', source: 'devices',
        paint: {
          'circle-radius': ['case', ['get', 'selected'], 16, 11],
          'circle-color': ['case', ['get', 'playback'], '#f59e0b', ['get', 'online'], '#2dd4bf', '#94a3b8'],
          'circle-opacity': ['case', ['==', ['get', 'status'], 'stale'], 0.08, 0.25],
        },
      });
      m.addLayer({
        id: 'devices', type: 'circle', source: 'devices',
        paint: {
          'circle-radius': 6, 'circle-stroke-width': 2, 'circle-stroke-color': '#0b1220',
          'circle-color': ['case', ['get', 'playback'], ['case', ['==', ['get', 'status'], 'measured'], '#d97706', '#fde68a'],
            ['!=', ['get', 'color'], ''], ['get', 'color'],
            ['==', ['get', 'source'], 'manual'], '#a78bfa', ['get', 'online'], '#14b8a6', '#94a3b8'],
          'circle-opacity': ['case', ['==', ['get', 'status'], 'stale'], 0.4, 1],
          'circle-stroke-opacity': ['case', ['==', ['get', 'status'], 'stale'], 0.4, 1],
        },
      });
      m.addLayer({
        id: 'devices-label', type: 'symbol', source: 'devices',
        layout: { 'text-field': ['get', 'deviceId'], 'text-size': 11, 'text-offset': [0, 1.4], 'text-anchor': 'top', 'text-font': ['Noto Sans Regular'] },
        paint: { 'text-color': '#0f172a', 'text-halo-color': '#ffffff', 'text-halo-width': 1.5 },
      });
      m.on('click', 'devices', (e) => { const id = e.features?.[0]?.properties?.deviceId; if (id && !cb.current.drawing) cb.current.onSelect(id); });
      m.on('mouseenter', 'devices', () => { m.getCanvas().style.cursor = 'pointer'; });
      m.on('mouseleave', 'devices', () => { m.getCanvas().style.cursor = ''; });
      setLoaded(true);
    });
    m.on('click', (e) => { if (cb.current.drawing) cb.current.onDraftPoint([e.lngLat.lng, e.lngLat.lat]); });
    map.current = m;
    return () => m.remove();
  }, []);

  useEffect(() => {
    if (!loaded || !map.current) return;
    (map.current.getSource('devices') as maplibregl.GeoJSONSource).setData({
      type: 'FeatureCollection',
      features: p.devices.filter((d) => d.position).map((d) => ({
        type: 'Feature', geometry: { type: 'Point', coordinates: [d.position.lon, d.position.lat] },
        properties: { deviceId: d.deviceId, online: d.online, source: d.position.source, selected: d.deviceId === p.selected,
          playback: p.variant === 'playback', status: d.status ?? 'measured', color: d.color ?? '' },
      })),
    });
  }, [loaded, p.devices, p.selected, p.variant]);

  useEffect(() => {
    if (!loaded || !map.current) return;
    const max = Math.max(1, ...(p.heat ?? []).map((c) => c[2]));
    (map.current.getSource('heat') as maplibregl.GeoJSONSource).setData({
      type: 'FeatureCollection',
      features: (p.heat ?? []).map(([lat, lon, n]) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] }, properties: { w: n / max } })),
    });
    if (p.fitBounds) {
      const [w, s, e, n] = p.fitBounds;
      map.current.fitBounds([[w, s], [e, n]], { padding: 30, maxZoom: 17, duration: 0 });
    }
  }, [loaded, p.heat, p.fitBounds]);

  useEffect(() => {
    if (!loaded || !map.current) return;
    (map.current.getSource('trails') as maplibregl.GeoJSONSource).setData({
      type: 'FeatureCollection',
      features: (p.trails ?? []).filter((t) => t.coords.length > 1).map((t) => ({
        type: 'Feature', geometry: { type: 'LineString', coordinates: t.coords }, properties: { deviceId: t.deviceId, selected: t.deviceId === p.selected },
      })),
    });
  }, [loaded, p.trails, p.selected]);

  useEffect(() => {
    if (!loaded || !map.current) return;
    (map.current.getSource('fences') as maplibregl.GeoJSONSource).setData({
      type: 'FeatureCollection', features: p.geofences.map((g) => ({ type: 'Feature', geometry: g.geometry, properties: { name: g.name } })),
    });
  }, [loaded, p.geofences]);

  useEffect(() => {
    if (!loaded || !map.current) return;
    const pts = p.draft.map((c) => ({ type: 'Feature' as const, geometry: { type: 'Point' as const, coordinates: c }, properties: {} }));
    const line = p.draft.length > 1 ? [{ type: 'Feature' as const, geometry: { type: 'LineString' as const, coordinates: [...p.draft, p.draft[0]] }, properties: {} }] : [];
    (map.current.getSource('draft') as maplibregl.GeoJSONSource).setData({ type: 'FeatureCollection', features: [...pts, ...line] });
    map.current.getCanvas().style.cursor = p.drawing ? 'crosshair' : '';
  }, [loaded, p.draft, p.drawing]);

  return <div ref={el} className="map" data-testid="map" />;
}
