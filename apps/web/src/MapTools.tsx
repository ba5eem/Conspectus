import { useEffect, useRef, useState } from 'react';
import type maplibregl from 'maplibre-gl';
import type { MapProviders } from '#shared/mapproviders.ts';
import { areaM2, circleRing, distanceM, formatArea, formatDistance, parseImport, pathLengthM, rectangleRing, type LonLat } from '#shared/geo.ts';
import { api, errorText } from './api';
import { fitTo, type MapLayers } from './MapView';

/**
 * Map toolbar (S24, SPEC §13): basemap and 3D controls, layer visibility, fit, and tools: polygon,
 * circle and rectangle geofences, distance and area measurement, markers, waypoint routes, and
 * GeoJSON/KML import (as overlays or geofences). Tools draw into the map's `draft` source directly.
 */
export type Tool = 'none' | 'polygon' | 'circle' | 'rectangle' | 'measure-line' | 'measure-area' | 'marker' | 'waypoints';
export interface ViewOptions { baseStyle: string; terrain: boolean; altitude3d: boolean; cluster: boolean; layers: Required<MapLayers> }
export const DEFAULT_VIEW: ViewOptions = { baseStyle: 'streets', terrain: false, altitude3d: false, cluster: false, layers: { devices: true, labels: true, geofences: true, features: true, trails: true } };

const TOOL_LABEL: Record<Tool, string> = {
  none: '', polygon: 'Click points; Save when done', circle: 'Click the centre, then a point on the edge', rectangle: 'Click two opposite corners',
  'measure-line': 'Click points to measure a path', 'measure-area': 'Click points to measure an area', marker: 'Click to place the marker', waypoints: 'Click the route points in order',
};

export function MapToolbar({ map, ev, providers, view, setView, editable, devices, onChanged, basemap }: {
  map: maplibregl.Map | null; ev: any; providers: MapProviders | null; view: ViewOptions; setView: (v: ViewOptions) => void;
  editable: boolean; devices: any[]; onChanged: () => void; basemap: 'ok' | 'fallback';
}) {
  const [tool, setTool] = useState<Tool>('none');
  const [pts, setPts] = useState<LonLat[]>([]);
  const [hover, setHover] = useState<LonLat | null>(null);
  const [name, setName] = useState('');
  const [color, setColor] = useState('#6250d6');
  const [msg, setMsg] = useState('');
  const [importing, setImporting] = useState<{ fileName: string; features: any[]; warnings: string[] } | null>(null);
  const [layersOpen, setLayersOpen] = useState(false);
  const [expanded, setExpanded] = useState(false); // small screens: tools row hidden until opened
  const toolRef = useRef(tool);
  toolRef.current = tool;

  // Map clicks and pointer moves while a tool is active.
  useEffect(() => {
    if (!map) return;
    const click = (e: maplibregl.MapMouseEvent) => {
      const t = toolRef.current;
      if (t === 'none') return;
      const p: LonLat = [Number(e.lngLat.lng.toFixed(7)), Number(e.lngLat.lat.toFixed(7))];
      setPts((cur) => (t === 'marker' ? [p] : (t === 'circle' || t === 'rectangle') && cur.length >= 2 ? [p] : [...cur, p]));
    };
    const move = (e: maplibregl.MapMouseEvent) => { if (toolRef.current !== 'none') setHover([e.lngLat.lng, e.lngLat.lat]); };
    map.on('click', click); map.on('mousemove', move);
    return () => { try { map.off('click', click); map.off('mousemove', move); } catch { /* removed */ } };
  }, [map]);

  useEffect(() => {
    if (!map) return;
    if (!(map as any).style) return;
    (map as any).__cxToolDraft = tool !== 'none';
    map.getCanvas().style.cursor = tool !== 'none' ? 'crosshair' : '';
    if (tool === 'none') { setPts([]); setHover(null); }
  }, [tool, map]);

  // The shape being drawn (with a live preview to the pointer).
  const shape = (): { ring?: LonLat[]; line?: LonLat[]; point?: LonLat } => {
    const live = hover ? [...pts, hover] : pts;
    switch (tool) {
      case 'polygon': case 'measure-area': return live.length >= 3 ? { ring: [...live, live[0]] } : { line: live };
      case 'circle': return pts.length >= 1 && (pts[1] ?? hover) ? { ring: circleRing(pts[0], distanceM(pts[0], (pts[1] ?? hover)!)) } : {};
      case 'rectangle': return pts.length >= 1 && (pts[1] ?? hover) ? { ring: rectangleRing(pts[0], (pts[1] ?? hover)!) } : {};
      case 'measure-line': case 'waypoints': return { line: live };
      case 'marker': return pts[0] ? { point: pts[0] } : {};
      default: return {};
    }
  };
  const s = shape();
  useEffect(() => {
    if (!map || tool === 'none' || !(map as any).style) return;
    const feats: any[] = pts.map((c) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: c }, properties: {} }));
    if (s.ring) feats.push({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [s.ring] }, properties: {} });
    if (s.line && s.line.length > 1) feats.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: s.line }, properties: {} });
    (map.getSource('draft') as maplibregl.GeoJSONSource | undefined)?.setData({ type: 'FeatureCollection', features: feats });
  }, [map, tool, pts, hover]);
  // On unmount the map may already be removed (sibling cleanup order): never touch a removed map.
  useEffect(() => () => { try { if (map && (map as any).style) { (map as any).__cxToolDraft = false; (map.getSource('draft') as any)?.setData({ type: 'FeatureCollection', features: [] }); } } catch { /* removed */ } }, [map]);

  const measurement = (() => {
    const fixedLine = tool === 'waypoints' || tool === 'measure-line' ? pts : null;
    if (fixedLine && fixedLine.length > 1) return `${formatDistance(pathLengthM(fixedLine))}${hover ? ` (+${formatDistance(distanceM(fixedLine.at(-1)!, hover))} to pointer)` : ''}`;
    if ((tool === 'measure-area' || tool === 'polygon') && s.ring) return `${formatArea(areaM2(s.ring))} · perimeter ${formatDistance(pathLengthM(s.ring))}`;
    if (tool === 'circle' && s.ring && pts[0]) return `radius ${formatDistance(distanceM(pts[0], (pts[1] ?? hover)!))} · ${formatArea(areaM2(s.ring))}`;
    if (tool === 'rectangle' && s.ring) return `${formatArea(areaM2(s.ring))}`;
    return '';
  })();
  const complete = tool === 'polygon' ? pts.length >= 3 : tool === 'circle' || tool === 'rectangle' ? pts.length >= 2 : tool === 'marker' ? pts.length === 1 : tool === 'waypoints' ? pts.length >= 2 : false;

  async function save() {
    try {
      const n = name.trim() || (tool === 'marker' ? 'Marker' : tool === 'waypoints' ? 'Route' : 'Geofence');
      if (tool === 'polygon' || tool === 'circle' || tool === 'rectangle') {
        const ring = tool === 'polygon' ? [...pts, pts[0]] : shape().ring!;
        await api.post(`/api/events/${ev.id}/geofences`, { name: n, coordinates: ring });
      } else if (tool === 'marker') {
        await api.post(`/api/events/${ev.id}/map-features`, { kind: 'marker', name: n, geometry: { type: 'Point', coordinates: pts[0] }, style: { color, icon: 'diamond' } });
      } else if (tool === 'waypoints') {
        await api.post(`/api/events/${ev.id}/map-features`, { kind: 'waypoints', name: n, geometry: { type: 'LineString', coordinates: pts }, style: { color } });
      }
      setMsg(`Saved "${n}".`); setName(''); setTool('none'); onChanged();
    } catch (e) { setMsg(errorText(e)); }
  }

  async function onFile(file: File) {
    setMsg('');
    try {
      if (file.size > 2 * 1024 * 1024) throw new Error('file is larger than 2 MiB');
      const r = parseImport(file.name, await file.text());
      setImporting({ fileName: file.name, ...r });
    } catch (e) { setMsg(`Import failed: ${(e as Error).message}`); }
  }
  async function confirmImport(as: 'overlay' | 'geofences') {
    if (!importing) return;
    try {
      if (as === 'geofences') {
        const polys = importing.features.filter((f) => f.geometry.type === 'Polygon' || f.geometry.type === 'MultiPolygon');
        if (!polys.length) throw new Error('the file has no polygons to use as geofences');
        await api.post(`/api/events/${ev.id}/geofences/import`, { geofences: polys.map((f) => ({ name: f.properties.name.slice(0, 80), geometry: f.geometry })) });
        setMsg(`Imported ${polys.length} geofence(s) from ${importing.fileName}.`);
      } else {
        await api.post(`/api/events/${ev.id}/map-features`, { features: importing.features.map((f) => ({ kind: 'overlay', name: f.properties.name, geometry: f.geometry, style: { color }, source: importing.fileName.slice(0, 120) })) });
        setMsg(`Imported ${importing.features.length} overlay feature(s) from ${importing.fileName}.`);
      }
      setImporting(null); onChanged();
    } catch (e) { setMsg(errorText(e)); }
  }

  const located = devices.filter((d) => d.position);
  const setL = (k: keyof ViewOptions['layers'], v: boolean) => setView({ ...view, layers: { ...view.layers, [k]: v } });
  return (
    <div className={`map-toolbar ${expanded ? 'expanded' : ''}`} data-testid="map-toolbar">
      <div className="tb-row">
        <select aria-label="Basemap" value={view.baseStyle} onChange={(e) => setView({ ...view, baseStyle: e.target.value })} data-testid="basemap">
          {(providers?.styles ?? [{ id: 'streets', label: 'Streets' }]).map((st: any) => <option key={st.id} value={st.id}>{st.label}</option>)}
          <option value="satellite" disabled={!providers?.satellite.available}>{providers?.satellite.available ? 'Satellite' : 'Satellite (not configured)'}</option>
        </select>
        <label className="tb-check" title={providers?.terrain.available ? '3D terrain from the configured elevation provider' : providers?.terrain.reason}>
          <input type="checkbox" checked={view.terrain} disabled={!providers?.terrain.available} onChange={(e) => setView({ ...view, terrain: e.target.checked })} /> Terrain</label>
        <label className="tb-check" title="Columns from the ground to each device's altitude (needs an altitude mapping)"><input type="checkbox" checked={view.altitude3d} onChange={(e) => setView({ ...view, altitude3d: e.target.checked })} /> Altitude 3D</label>
        <label className="tb-check" title="Group nearby devices into clusters"><input type="checkbox" checked={view.cluster} onChange={(e) => setView({ ...view, cluster: e.target.checked })} data-testid="cluster-toggle" /> Cluster</label>
        <div className="tb-pop">
          <button type="button" className="tb-btn" aria-expanded={layersOpen} onClick={() => setLayersOpen(!layersOpen)}>Layers</button>
          {layersOpen && <div className="tb-menu" role="menu">{([['devices', 'Devices'], ['labels', 'Labels'], ['geofences', 'Geofences'], ['features', 'Markers & overlays'], ['trails', 'Trails']] as const).map(([k, l]) => (
            <label key={k} className="tb-check"><input type="checkbox" checked={view.layers[k]} onChange={(e) => setL(k, e.target.checked)} /> {l}</label>))}</div>}
        </div>
        <button type="button" className="tb-btn tb-more" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>Tools</button>
        <button type="button" className="tb-btn" disabled={!located.length || !map} onClick={() => map && fitTo(map, located.map((d) => [d.position.lon, d.position.lat]))} data-testid="fit-devices">Fit devices</button>
      </div>
      <div className="tb-row">
        {(['measure-line', 'measure-area'] as Tool[]).map((t) => (
          <button key={t} type="button" className={`tb-btn ${tool === t ? 'on' : ''}`} aria-pressed={tool === t} onClick={() => setTool(tool === t ? 'none' : t)} data-testid={`tool-${t}`}>{t === 'measure-line' ? 'Distance' : 'Area'}</button>))}
        {editable && (['polygon', 'circle', 'rectangle', 'marker', 'waypoints'] as Tool[]).map((t) => (
          <button key={t} type="button" className={`tb-btn ${tool === t ? 'on' : ''}`} aria-pressed={tool === t} onClick={() => setTool(tool === t ? 'none' : t)} data-testid={`tool-${t}`}>
            {({ polygon: 'Polygon', circle: 'Circle', rectangle: 'Rectangle', marker: 'Marker', waypoints: 'Route' } as Record<string, string>)[t]}</button>))}
        {editable && <label className="tb-btn file">Import<input type="file" accept=".geojson,.json,.kml,application/geo+json,application/vnd.google-earth.kml+xml" onChange={(e) => { const f = e.target.files?.[0]; if (f) onFile(f); e.target.value = ''; }} data-testid="import-file" /></label>}
      </div>
      {tool !== 'none' && <div className="tb-row tool-panel" data-testid="tool-panel">
        <span className="small">{TOOL_LABEL[tool]}</span>
        {measurement && <strong className="small tabular" data-testid="measurement">{measurement}</strong>}
        {(tool === 'polygon' || tool === 'circle' || tool === 'rectangle' || tool === 'marker' || tool === 'waypoints') && <>
          <input className="small-input" placeholder={tool === 'marker' ? 'Marker name' : tool === 'waypoints' ? 'Route name' : 'Geofence name'} value={name} onChange={(e) => setName(e.target.value)} aria-label="Name" />
          {(tool === 'marker' || tool === 'waypoints') && <input type="color" value={color} onChange={(e) => setColor(e.target.value)} aria-label="Colour" />}
          <button type="button" className="small-btn" disabled={!complete} onClick={save} data-testid="tool-save">Save</button></>}
        {pts.length > 0 && <button type="button" className="small-btn ghost" onClick={() => setPts(pts.slice(0, -1))}>Undo point</button>}
        <button type="button" className="small-btn ghost" onClick={() => setTool('none')}>{tool.startsWith('measure') ? 'Done' : 'Cancel'}</button>
      </div>}
      {importing && <div className="tb-row tool-panel" data-testid="import-panel">
        <span className="small">{importing.fileName}: {importing.features.length} feature(s) ({[...new Set(importing.features.map((f) => f.geometry.type))].join(', ')}){importing.warnings.length ? `; ${importing.warnings.length} skipped` : ''}</span>
        <button type="button" className="small-btn" onClick={() => confirmImport('overlay')} data-testid="import-overlay">Add as overlay</button>
        <button type="button" className="small-btn" disabled={!importing.features.some((f) => f.geometry.type.includes('Polygon'))} onClick={() => confirmImport('geofences')} data-testid="import-geofences">Add polygons as geofences</button>
        <button type="button" className="small-btn ghost" onClick={() => setImporting(null)}>Cancel</button>
      </div>}
      {basemap === 'fallback' && <p className="tb-note small" role="status">Basemap unavailable: showing a plain grid. Devices, geofences and overlays are still shown.</p>}
      {view.baseStyle === 'satellite' && !providers?.satellite.available && <p className="tb-note small">{providers?.satellite.reason}</p>}
      {msg && <p className="tb-note small" data-testid="tool-msg">{msg}</p>}
    </div>
  );
}
