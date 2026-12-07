import { useCallback, useEffect, useState } from 'react';
import { api, errorText, fmt, navigate, relative } from '../api';
import { MapView } from '../MapView';
import { DEFAULT_VIEW, MapToolbar, type ViewOptions } from '../MapTools';
import { useMapProviders } from '../providers';
import { effectiveTheme } from '../theme';
import { useLiveState } from '../live';
import { PlaybackTab } from './Playback';
import { AnalyticsTab } from './Analytics';
import { ReportsTab } from './Reports';
import { StateBadge } from './Dashboard';
import { ConnectPanel, DeviceDiagnostics } from './Connect';
import { DeviceHistory, FieldValue, InspectorPanel, OverviewTab, SimulateTab } from './Setup';
import { SCHEMA_PRESETS } from '#shared/templates.ts';

const LIVE = ['preflight', 'active', 'post_event'];
const TABS = ['Overview', 'Map', 'Playback', 'Analytics', 'Reports', 'Schema', 'Devices', 'Groups', 'Geofences', 'Alerts & rules', 'Simulate', 'Data', 'Team', 'Settings'] as const;
type Tab = (typeof TABS)[number];
/** Role-based UI (ADR 0017); the server enforces the same rules. */
export const canEdit = (ev: any) => ev.role === 'owner' || ev.role === 'admin';
export const isOwner = (ev: any) => ev.role === 'owner';
const tabsFor = (ev: any): readonly Tab[] => TABS.filter((t) => (t === 'Settings' ? isOwner(ev) : t === 'Team' || t === 'Simulate' ? canEdit(ev) : true));

export function EventPage({ id }: { id: string }) {
  const [ev, setEv] = useState<any>(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<Tab>('Map');
  const load = useCallback(() => api.get(`/api/events/${id}`).then((r) => setEv(r.event), (e) => setError(errorText(e))), [id]);
  useEffect(() => { load(); const t = setInterval(load, 4000); return () => clearInterval(t); }, [load]);

  if (error && !ev) return <p className="error">{error}</p>;
  if (!ev) return <p className="muted">Loading…</p>;
  const live = LIVE.includes(ev.state);

  return (
    <div>
      <div className="event-head">
        <div>
          <a className="muted small" href="/app" onClick={(e) => { e.preventDefault(); navigate('/app'); }}>← All events</a>
          <h1>{ev.name} <StateBadge state={ev.state} /></h1>
          <p className="muted small">{ev.slug} · {ev.timezone}{ev.description ? ` · ${ev.description}` : ''}</p>
        </div>
        <Timeline ev={ev} />
      </div>
      <Countdown ev={ev} />
      {ev.state === 'failed' && <p className="error">Provisioning failed: {ev.lastError}</p>}
      {['scheduled', 'provisioning'].includes(ev.state) && (
        <div className="card notice">
          {ev.state === 'scheduled' ? <>The isolated environment will be provisioned at <strong>{fmt(ev.provisionAt, ev.timezone)}</strong> ({relative(ev.provisionAt)}), when preflight begins.
            {isOwner(ev) && <> <button className="ghost small-btn" data-testid="cancel-reservation" onClick={async () => { if (window.confirm('Cancel this reservation? The capacity is released and nothing is created.')) { try { await api.post(`/api/events/${ev.id}/cancel`, {}); load(); } catch (e) { setError(errorText(e)); } } }}>Cancel reservation</button></>}</>
            : <>Provisioning the event's dedicated database, worker, network and volume…</>}
        </div>
      )}
      {['destroying', 'destroyed'].includes(ev.state) ? <Receipt ev={ev} /> : live ? (
        <>
          {!canEdit(ev) && <p className="card notice small" data-testid="observer-note">You are an <strong>observer</strong> of this event: you can view the map, playback, analytics, alerts and reports, but not change anything or export raw data.</p>}
          <div className="tabs" role="tablist" aria-label="Event sections" onKeyDown={(e) => {
            // Arrow keys move between tabs (WAI-ARIA tabs pattern).
            const list = tabsFor(ev); const i = list.indexOf(tab);
            const next = e.key === 'ArrowRight' ? list[(i + 1) % list.length] : e.key === 'ArrowLeft' ? list[(i - 1 + list.length) % list.length] : e.key === 'Home' ? list[0] : e.key === 'End' ? list[list.length - 1] : null;
            if (next) { e.preventDefault(); setTab(next); requestAnimationFrame(() => (document.getElementById(`tab-${next}`) as HTMLElement | null)?.focus()); }
          }}>{tabsFor(ev).map((t) => <button key={t} id={`tab-${t}`} role="tab" aria-selected={t === tab} aria-controls="tab-panel" tabIndex={t === tab ? 0 : -1} className={t === tab ? 'tab active' : 'tab'} onClick={() => setTab(t)}>{t}</button>)}</div>
          <div id="tab-panel" role="tabpanel" aria-labelledby={`tab-${tab}`}>
          {tab === 'Overview' && <OverviewTab ev={ev} onTab={(t) => setTab(t as Tab)} />}
          {tab === 'Map' && <MapTab ev={ev} />}
          {tab === 'Groups' && <GroupsTab ev={ev} />}
          {tab === 'Geofences' && <GeofencesTab ev={ev} onTab={(t) => setTab(t as Tab)} />}
          {tab === 'Simulate' && canEdit(ev) && <SimulateTab ev={ev} />}
          {tab === 'Playback' && <PlaybackTab ev={ev} />}
          {tab === 'Analytics' && <AnalyticsTab ev={ev} />}
          {tab === 'Reports' && <ReportsTab ev={ev} />}
          {tab === 'Schema' && <SchemaTab ev={ev} />}
          {tab === 'Devices' && <DevicesTab ev={ev} />}
          {tab === 'Alerts & rules' && <AlertsTab ev={ev} />}
          {tab === 'Data' && <DataTab ev={ev} />}
          {tab === 'Team' && canEdit(ev) && <TeamTab ev={ev} />}
          {tab === 'Settings' && isOwner(ev) && <><AccessSettings ev={ev} onSaved={load} /><PreflightClear ev={ev} /><DangerZone ev={ev} onDone={load} /></>}
          </div>
        </>
      ) : null}
      {['scheduled', 'failed'].includes(ev.state) && <DangerZone ev={ev} onDone={load} />}
    </div>
  );
}

/** Live countdown to the next lifecycle boundary and the remaining export window (SPEC §8). */
export function countdownText(ev: any, now = Date.now()): string | null {
  const t = (d: string) => new Date(d).getTime();
  const span = (ms: number) => {
    const s = Math.max(0, Math.floor(ms / 1000));
    const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
    return d > 0 ? `${d} d ${h} h` : h > 0 ? `${h} h ${m} min` : `${m} min ${s % 60} s`;
  };
  switch (ev.state) {
    case 'scheduled': return `Preflight begins in ${span(t(ev.provisionAt) - now)}`;
    case 'preflight': return `Preflight: the event starts in ${span(t(ev.startsAt) - now)}`;
    case 'active': return `Live: the event ends in ${span(t(ev.endsAt) - now)} · data available for ${span(t(ev.expiresAt) - now)}`;
    case 'post_event': return `Post-event: ${span(t(ev.expiresAt) - now)} left to export data before automatic destruction`;
    default: return null;
  }
}

function Countdown({ ev }: { ev: any }) {
  const [, tick] = useState(0);
  useEffect(() => { const i = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(i); }, []);
  const text = countdownText(ev);
  if (!text) return null;
  return <p className={`countdown ${ev.state === 'post_event' ? 'warn' : ''}`} data-testid="countdown" role="timer" aria-live="off">{text}</p>;
}

function Timeline({ ev }: { ev: any }) {
  const items = [['Preflight', ev.provisionAt], ['Start', ev.startsAt], ['End', ev.endsAt], ['Expires', ev.expiresAt]];
  return (
    <div className="timeline">
      {items.map(([l, d]) => (
        <div key={l} className={new Date(d).getTime() <= Date.now() ? 'past' : ''}><span className="small muted">{l}</span><strong className="small">{fmt(d, ev.timezone)}</strong><span className="small muted">{relative(d)}</span></div>
      ))}
    </div>
  );
}

function MapTab({ ev }: { ev: any }) {
  const { state, alerts, mode, error: liveError } = useLiveState(ev.id);
  const [fences, setFences] = useState<any[]>([]);
  const [schema, setSchema] = useState<any>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [recent, setRecent] = useState<any[]>([]);
  const [error, setError] = useState('');
  const [trail, setTrail] = useState<[number, number][]>([]);
  const [features, setFeatures] = useState<any[]>([]);
  const [mapRef, setMapRef] = useState<any>(null);
  const [basemap, setBasemap] = useState<'ok' | 'fallback'>('ok');
  const providers = useMapProviders();
  const viewKey = `cx-map-view-${ev.id}`;
  // Basemap follows the theme until the researcher picks one (S26).
  const [view, setViewState] = useState<ViewOptions>(() => { try { return { ...DEFAULT_VIEW, baseStyle: effectiveTheme() === 'dark' ? 'dark' : 'streets', ...JSON.parse(localStorage.getItem(viewKey) ?? '{}') }; } catch { return DEFAULT_VIEW; } });
  const setView = (v: ViewOptions) => { setViewState(v); try { localStorage.setItem(viewKey, JSON.stringify(v)); } catch { /* private mode */ } };
  const [valueFilter, setValueFilter] = useState<{ field: string; min: string; max: string }>({ field: '', min: '', max: '' });

  const loadFences = () => api.get(`/api/events/${ev.id}/geofences`).then((r) => setFences(r.geofences));
  const loadFeatures = () => api.get(`/api/events/${ev.id}/map-features`).then((r) => setFeatures(r.features), () => {});
  useEffect(() => {
    loadFences(); loadFeatures();
    api.get(`/api/events/${ev.id}/schema`).then((r) => setSchema(r.schema?.definition ?? null));
  }, [ev.id]);
  useEffect(() => {
    if (!selected) return;
    const f = () => api.get(`/api/events/${ev.id}/telemetry?device=${encodeURIComponent(selected)}&limit=10`).then((r) => setRecent(r.messages));
    f(); // re-fetched whenever a new message arrives (pushed or polled counts)
  }, [selected, state?.counts?.accepted]);

  const [groupFilter, setGroupFilter] = useState<string | null>(null);
  const groups: any[] = state?.groups ?? [];
  const colorOf = (d: any) => groups.find((g) => d.groupIds?.includes(g.id))?.color;
  const vf = valueFilter;
  const passesValue = (d: any) => {
    if (!vf.field) return true;
    const v = d.values?.[vf.field];
    if (typeof v !== 'number') return false;
    return (vf.min === '' || v >= Number(vf.min)) && (vf.max === '' || v <= Number(vf.max));
  };
  const shown = (state?.devices ?? []).filter((d: any) => (!groupFilter || d.groupIds?.includes(groupFilter)) && passesValue(d)).map((d: any) => ({ ...d, color: d.color ?? colorOf(d) }));
  const featureGeo = features.map((f) => ({ type: 'Feature', geometry: f.geometry, properties: { ...f.style, id: f.id, name: f.name, kind: f.kind } }));
  const dev = state?.devices.find((d: any) => d.deviceId === selected);
  const units = Object.fromEntries((schema?.fields ?? []).map((f: any) => [f.name, f]));
  return (
    <div className="cop">
      <div className="map-wrap">
        <MapView center={state?.event.mapCenter ?? ev.mapCenter} devices={shown} geofences={fences} selected={selected}
          onSelect={setSelected} drawing={false} draft={[]} onDraftPoint={() => {}} popup fieldInfo={units}
          trails={selected && trail.length > 1 ? [{ deviceId: selected, coords: trail }] : []}
          providers={providers} baseStyle={view.baseStyle} terrain={view.terrain} altitude3d={view.altitude3d} cluster={view.cluster}
          layers={view.layers} features={featureGeo} onMap={setMapRef} onBasemapStatus={setBasemap} autoFit
          onDeleteShape={canEdit(ev) ? async (s) => {
            try { await api.del(`/api/events/${ev.id}/${s.kind === 'geofence' ? 'geofences' : 'map-features'}/${s.id}`); }
            catch (e) { throw new Error(errorText(e)); }
            if (s.kind === 'geofence') loadFences(); else loadFeatures();
          } : undefined} />
        <MapToolbar map={mapRef} ev={ev} providers={providers} view={view} setView={setView} editable={canEdit(ev)} devices={shown}
          onChanged={() => { loadFences(); loadFeatures(); }} basemap={basemap} />
      </div>
      <aside className="side">
        {(error || liveError) && <p className="error small">{error || liveError}</p>}
        <p className="muted small live-status" data-testid="live-status" data-mode={mode}>
          <span className={`dot ${mode}`} /> {mode === 'live' ? 'Live: updates pushed' : mode === 'polling' ? 'Reconnecting: refreshing every 2 s' : 'Connecting…'}
        </p>
        {groups.length > 0 && (
          <div className="group-chips" data-testid="group-filter">
            <button className={`chip ${groupFilter === null ? 'on' : ''}`} onClick={() => setGroupFilter(null)}>All</button>
            {groups.map((g) => <button key={g.id} className={`chip ${groupFilter === g.id ? 'on' : ''}`} onClick={() => setGroupFilter(groupFilter === g.id ? null : g.id)}><span className="swatch" style={{ background: g.color }} />{g.name}</button>)}
          </div>
        )}
        {(schema?.fields ?? []).some((f: any) => f.type === 'number' || f.type === 'integer') && (
          <div className="value-filter row" data-testid="value-filter">
            <select className="small-input" value={vf.field} onChange={(e) => setValueFilter({ ...vf, field: e.target.value })} aria-label="Filter devices by value">
              <option value="">Filter by value…</option>{(schema?.fields ?? []).filter((f: any) => f.type === 'number' || f.type === 'integer').map((f: any) => <option key={f.name} value={f.name}>{f.label ?? f.name}</option>)}</select>
            {vf.field && <><input className="small-input" type="number" step="any" placeholder="min" value={vf.min} onChange={(e) => setValueFilter({ ...vf, min: e.target.value })} aria-label="Minimum" />
              <input className="small-input" type="number" step="any" placeholder="max" value={vf.max} onChange={(e) => setValueFilter({ ...vf, max: e.target.value })} aria-label="Maximum" />
              <button className="ghost small-btn" onClick={() => setValueFilter({ field: '', min: '', max: '' })} aria-label="Clear filter">×</button></>}
          </div>)}
        <div className="stats">
          <div><strong>{state?.devices.length ?? 0}</strong><span>devices</span></div>
          <div><strong>{state?.counts.accepted ?? 0}</strong><span>accepted</span></div>
          <div><strong>{state?.counts.rejected ?? 0}</strong><span>rejected</span></div>
          <div><strong>{state?.counts.alerts ?? 0}</strong><span>alerts</span></div>
        </div>
        {dev ? (
          <div className="card detail" data-testid="device-detail">
            <div className="detail-head"><h3>{dev.deviceId}</h3><button className="ghost small-btn" onClick={() => setSelected(null)}>×</button></div>
            <p className="muted small">{dev.simulated && <span className="badge sim">simulated</span>} {dev.name || 'Unnamed device'} · {dev.revoked ? 'revoked' : dev.online ? 'online' : 'offline'} · last measured {relative(dev.lastMeasuredAt)}
              {dev.groupIds?.length > 0 && <> · {groups.filter((g) => dev.groupIds.includes(g.id)).map((g) => g.name).join(', ')}</>}
              {dev.expectedIntervalSeconds && <> · expected every {dev.expectedIntervalSeconds} s</>}</p>
            {dev.position && <p className="small">📍 {dev.position.lat.toFixed(5)}, {dev.position.lon.toFixed(5)} <span className="muted">({dev.position.source})</span></p>}
            <table className="kv"><tbody>
              {Object.entries(dev.values).filter(([k]) => !['message_id', 'device_id', 'timestamp'].includes(k)).map(([k, v]) => {
                const f: any = units[k];
                const warn = f && typeof v === 'number' && ((f.warningMax !== undefined && v > f.warningMax) || (f.warningMin !== undefined && v < f.warningMin));
                if (f?.visualization === 'none') return null;
                return <tr key={k} className={warn ? 'warn' : ''} title={warn ? `Outside the warning range (${f.warningMin ?? '−∞'} – ${f.warningMax ?? '∞'})` : undefined}><th>{f?.label ?? k}</th><td><FieldValue f={f} v={v} />{warn ? ' ⚠' : ''}</td></tr>;
              })}
            </tbody></table>
            <p className="small muted">{dev.messageCount} messages · {dev.lateCount} late arrivals</p>
            <DeviceHistory ev={ev} deviceId={dev.deviceId} schema={schema} onTrail={setTrail} />
            <h4>Recent messages</h4>
            <ul className="recent">{recent.map((m) => <li key={m.messageId} className="small"><code>{m.messageId}</code> {fmt(m.measuredAt)} {m.isTest && <span className="badge">test</span>}</li>)}</ul>
          </div>
        ) : (
          <div className="list compact">
            {shown.map((d: any) => (
              <button key={d.deviceId} className="device-row" onClick={() => setSelected(d.deviceId)}>
                <span className={`dot ${d.online ? 'on' : ''}`} /> {d.deviceId}<span className="muted small right">{relative(d.lastReceivedAt)}</span>
              </button>
            ))}
            {state && state.devices.length === 0 && <p className="muted small">No devices yet. Register them on the Devices tab.</p>}
          </div>
        )}
        <h4>Alerts</h4>
        <ul className="alerts">
          {alerts.filter((a: any) => a.status !== 'resolved' && !a.historical).slice(0, 15).map((a: any) => <li key={a.id} className={`alert sev-${a.severity ?? 'info'}`}><span className="small"><span className={`badge sev ${a.severity ?? 'info'}`}>{a.severity ?? 'info'}</span> {a.message}</span><span className="muted small">{fmt(a.measuredAt, ev.timezone)}</span></li>)}
          {alerts.filter((a: any) => a.status !== 'resolved' && !a.historical).length === 0 && <li className="muted small">No current alerts.</li>}
        </ul>
      </aside>
    </div>
  );
}

const FIELD_TYPES = ['number', 'integer', 'string', 'boolean', 'timestamp', 'json'];
const SEMANTIC = ['latitude', 'longitude', 'altitude', 'battery', 'speed', 'heading', 'signal'];
const TEMPLATE = {
  fields: [
    { name: 'latitude', type: 'number', required: true, unit: '°' }, { name: 'longitude', type: 'number', required: true, unit: '°' },
    { name: 'altitude', type: 'number', unit: 'm' }, { name: 'battery', type: 'number', min: 0, max: 100, unit: '%' },
    { name: 'speed', type: 'number', unit: 'm/s' }, { name: 'temperature', type: 'number', unit: '°C', warningMax: 40 },
    { name: 'flight_mode', type: 'string', enum: ['AUTO', 'LOITER', 'MANUAL'] }, { name: 'armed', type: 'boolean' },
  ],
  mapping: { latitude: 'latitude', longitude: 'longitude', altitude: 'altitude', battery: 'battery', speed: 'speed' },
  additionalFields: 'keep',
};

function SchemaTab({ ev }: { ev: any }) {
  const [def, setDef] = useState<any>({ fields: [], mapping: {}, additionalFields: 'keep' });
  const [version, setVersion] = useState<number | null>(null);
  const [msg, setMsg] = useState('');
  useEffect(() => { api.get(`/api/events/${ev.id}/schema`).then((r) => { if (r.schema) { setDef(r.schema.definition); setVersion(r.schema.version); } }); }, [ev.id]);
  const upd = (i: number, k: string, v: any) => setDef((d: any) => ({ ...d, fields: d.fields.map((f: any, j: number) => (j === i ? { ...f, [k]: v === '' ? undefined : v } : f)) }));
  async function save() {
    try {
      const r = await api.put(`/api/events/${ev.id}/schema`, def);
      setVersion(r.schema.version); setMsg(`Saved as version ${r.schema.version}. Earlier data keeps its original schema version.`);
    } catch (e) { setMsg(errorText(e)); }
  }
  const numeric = def.fields.filter((f: any) => f.type === 'number' || f.type === 'integer');
  return (
    <div className="card">
      <div className="detail-head"><h3>Telemetry schema {version !== null && <span className="muted small">v{version}</span>}</h3>
        <select className="small-input" value="" onChange={(e) => { if (e.target.value === '__drone') return setDef(TEMPLATE); const p = SCHEMA_PRESETS.find((x) => x.id === e.target.value); if (p) setDef(structuredClone(p.schema)); }} aria-label="Start from a preset" data-testid="schema-presets">
          <option value="">Start from a preset…</option><option value="__drone">Drone (classic)</option>{SCHEMA_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div>
      <p className="muted small">Define the fields your devices send. Envelope keys <code>message_id</code>, <code>device_id</code> and <code>timestamp</code> are always required by ingestion.</p>
      <table className="grid">
        <thead><tr><th>Field</th><th>Label</th><th>Type</th><th>Unit</th><th>Req.</th><th>Min</th><th>Max</th><th>Enum (comma)</th><th title="Highlight values below">Warn &lt;</th><th title="Highlight values above">Warn &gt;</th><th>Show as</th><th /></tr></thead>
        <tbody>{def.fields.map((f: any, i: number) => (
          <tr key={i}>
            <td><input value={f.name} onChange={(e) => upd(i, 'name', e.target.value)} aria-label="Field name" /></td>
            <td><input value={f.label ?? ''} onChange={(e) => upd(i, 'label', e.target.value)} aria-label="Display label" title={f.description ?? ''} /></td>
            <td><select value={f.type} onChange={(e) => upd(i, 'type', e.target.value)}>{FIELD_TYPES.map((t) => <option key={t}>{t}</option>)}</select></td>
            <td><input value={f.unit ?? ''} onChange={(e) => upd(i, 'unit', e.target.value)} /></td>
            <td><input type="checkbox" checked={!!f.required} onChange={(e) => upd(i, 'required', e.target.checked)} /></td>
            <td><input type="number" value={f.min ?? ''} onChange={(e) => upd(i, 'min', e.target.value === '' ? '' : Number(e.target.value))} /></td>
            <td><input type="number" value={f.max ?? ''} onChange={(e) => upd(i, 'max', e.target.value === '' ? '' : Number(e.target.value))} /></td>
            <td><input value={(f.enum ?? []).join(',')} onChange={(e) => upd(i, 'enum', e.target.value ? e.target.value.split(',').map((s) => s.trim()) : '')} /></td>
            <td><input type="number" value={f.warningMin ?? ''} onChange={(e) => upd(i, 'warningMin', e.target.value === '' ? '' : Number(e.target.value))} aria-label="Warning below" /></td>
            <td><input type="number" value={f.warningMax ?? ''} onChange={(e) => upd(i, 'warningMax', e.target.value === '' ? '' : Number(e.target.value))} aria-label="Warning above" /></td>
            <td><select value={f.visualization ?? ''} onChange={(e) => upd(i, 'visualization', e.target.value)} aria-label="Default visualization"><option value="">auto</option><option value="line">chart</option><option value="gauge">gauge</option><option value="text">text</option><option value="none">hidden</option></select></td>
            <td><button className="ghost small-btn" onClick={() => setDef((d: any) => ({ ...d, fields: d.fields.filter((_: any, j: number) => j !== i) }))}>×</button></td>
          </tr>
        ))}</tbody>
      </table>
      <button className="ghost small-btn" onClick={() => setDef((d: any) => ({ ...d, fields: [...d.fields, { name: '', type: 'number' }] }))}>+ Add field</button>
      <h4>Semantic mapping</h4>
      <div className="row wrap">
        {SEMANTIC.map((k) => (
          <label key={k} className="small">{k}
            <select value={def.mapping?.[k] ?? ''} onChange={(e) => setDef((d: any) => ({ ...d, mapping: { ...d.mapping, [k]: e.target.value || undefined } }))}>
              <option value="">—</option>{numeric.map((f: any) => <option key={f.name}>{f.name}</option>)}
            </select>
          </label>
        ))}
        <label className="small">Unknown fields
          <select value={def.additionalFields} onChange={(e) => setDef((d: any) => ({ ...d, additionalFields: e.target.value }))}><option value="keep">keep</option><option value="reject">reject</option></select>
        </label>
      </div>
      {canEdit(ev) ? <><button onClick={save}>Save new schema version</button> {msg && <span className="small">{msg}</span>}</> : <p className="muted small">Read-only (observer).</p>}
      <SchemaVersions ev={ev} version={version} />
      {canEdit(ev) && <SaveTemplate ev={ev} />}
    </div>
  );
}

/** Schema history: older data keeps the version it was validated against (SPEC §11). */
function SchemaVersions({ ev, version }: { ev: any; version: number | null }) {
  const [list, setList] = useState<any[]>([]);
  useEffect(() => { api.get(`/api/events/${ev.id}/schema/versions`).then((r) => setList(r.versions), () => {}); }, [ev.id, version]);
  if (list.length < 2) return null;
  return (
    <details className="small versions"><summary>Schema history ({list.length} versions)</summary>
      <table className="grid"><thead><tr><th>Version</th><th>Saved</th><th>Fields</th><th>Messages validated with it</th></tr></thead>
        <tbody>{list.map((v) => <tr key={v.version}><td>v{v.version}</td><td>{fmt(v.createdAt, ev.timezone)}</td><td>{v.fields}</td><td className="tabular">{v.messages}</td></tr>)}</tbody></table>
    </details>
  );
}

/** Geofences and map features (S24): rename, enable/disable, delete. Drawing and import are on the Map toolbar. */
function GeofencesTab({ ev, onTab }: { ev: any; onTab: (t: string) => void }) {
  const [fences, setFences] = useState<any[]>([]);
  const [features, setFeatures] = useState<any[]>([]);
  const [msg, setMsg] = useState('');
  const load = () => {
    api.get(`/api/events/${ev.id}/geofences`).then((r) => setFences(r.geofences));
    api.get(`/api/events/${ev.id}/map-features`).then((r) => setFeatures(r.features), () => {});
  };
  useEffect(() => { load(); }, [ev.id]);
  const patch = async (g: any, body: object) => { try { await api.patch(`/api/events/${ev.id}/geofences/${g.id}`, body); load(); } catch (e) { setMsg(errorText(e)); } };
  const remove = async (path: 'geofences' | 'map-features', x: any) => {
    if (!window.confirm(`Delete "${x.name}"? This cannot be undone.`)) return;
    try { await api.del(`/api/events/${ev.id}/${path}/${x.id}`); setMsg(''); load(); } catch (e) { setMsg(errorText(e)); }
  };
  const editable = canEdit(ev);
  return (
    <div className="grid-2">
      <div className="card" data-testid="geofence-list">
        <h3>Geofences</h3>
        <p className="muted small">Entry and exit raise informational alerts; add rules on the Alerts tab for time in a zone. Disabled geofences stay on the map but never trigger alerts. Draw polygons, circles or rectangles, or import KML/GeoJSON, from the <button className="linkish" onClick={() => onTab('Map')}>Map</button> toolbar. To delete one, click it on the map or use Delete here.</p>
        <table className="grid small"><thead><tr><th>Name</th><th>Active</th><th /></tr></thead>
          <tbody>{fences.map((g) => (
            <tr key={g.id}>
              <td>{editable ? <input defaultValue={g.name} aria-label="Geofence name" onBlur={(e) => e.target.value.trim() && e.target.value !== g.name && patch(g, { name: e.target.value.trim() })} /> : g.name}</td>
              <td><input type="checkbox" checked={g.active} disabled={!editable} onChange={(e) => patch(g, { active: e.target.checked })} aria-label={`${g.name} active`} /></td>
              <td>{editable && <button className="ghost small-btn danger-text" onClick={() => remove('geofences', g)} aria-label={`Delete ${g.name}`}>Delete</button>}</td>
            </tr>))}
            {fences.length === 0 && <tr><td colSpan={3} className="muted">None yet.</td></tr>}</tbody></table>
      </div>
      <div className="card" data-testid="feature-list">
        <h3>Markers, routes and overlays</h3>
        <p className="muted small">Shown on the map for orientation only; they never trigger alerts.</p>
        <ul className="recent small">{features.map((f) => (
          <li key={f.id}><span className="swatch" style={{ background: f.style?.color ?? '#6250d6' }} /> <strong>{f.name}</strong> <span className="muted">{f.kind}{f.source ? ` · ${f.source}` : ''} · {f.geometry.type}</span>
            {editable && <button className="ghost small-btn danger-text" onClick={() => remove('map-features', f)} aria-label={`Delete ${f.name}`}>Delete</button>}</li>))}
          {features.length === 0 && <li className="muted">None yet.</li>}</ul>
      </div>
      {msg && <p className="error small">{msg}</p>}
    </div>
  );
}

function GroupsTab({ ev }: { ev: any }) {
  const [devices, setDevices] = useState<any[]>([]);
  const load = () => api.get(`/api/events/${ev.id}/devices`).then((r) => setDevices(r.devices));
  useEffect(() => { load(); }, [ev.id]);
  return <div className="narrow"><GroupsPanel ev={ev} devices={devices} onChange={load} /></div>;
}

function DevicesTab({ ev }: { ev: any }) {
  const [devices, setDevices] = useState<any[]>([]);
  const [issued, setIssued] = useState<{ deviceId: string; token: string }[]>([]);
  const [form, setForm] = useState({ deviceId: '', name: '', lat: '', lon: '', devEui: '' });
  const [csv, setCsv] = useState('device_id,name,description,latitude,longitude,dev_eui,group\n');
  const [msg, setMsg] = useState('');
  const [diag, setDiag] = useState<string | null>(null);
  const load = () => api.get(`/api/events/${ev.id}/devices`).then((r) => setDevices(r.devices));
  useEffect(() => { load(); }, [ev.id]);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    try {
      const r = await api.post(`/api/events/${ev.id}/devices`, {
        deviceId: form.deviceId, name: form.name,
        ...(form.lat && form.lon ? { latitude: Number(form.lat), longitude: Number(form.lon) } : {}),
        ...(form.devEui ? { devEui: form.devEui } : {}),
      });
      setIssued([r.device]); setForm({ deviceId: '', name: '', lat: '', lon: '', devEui: '' }); setMsg(''); load();
    } catch (err) { setMsg(errorText(err)); }
  }
  async function upload() {
    try {
      const r = await api.post(`/api/events/${ev.id}/devices/csv`, csv);
      setIssued(r.created); setMsg(r.errors.length ? `Skipped: ${r.errors.map((x: any) => `line ${x.line}: ${x.error}`).join('; ')}` : ''); load();
    } catch (err) { setMsg(errorText(err)); }
  }
  const act = async (id: string, what: 'revoke' | 'rotate') => {
    const r = await api.post(`/api/events/${ev.id}/devices/${encodeURIComponent(id)}/${what}`);
    if (what === 'rotate') setIssued([r.device]);
    load();
  };
  const download = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(issued, null, 2)], { type: 'application/json' }));
    Object.assign(document.createElement('a'), { href: url, download: `${ev.slug}-device-tokens.json` }).click();
  };

  return (
    <>
    {canEdit(ev) && <ConnectPanel ev={ev} />}
    <div className="grid-2">
      <div>
        {diag && <DeviceDiagnostics ev={ev} deviceId={diag} onClose={() => setDiag(null)} />}
        {issued.length > 0 && (
          <div className="card notice">
            <strong>New device tokens — copy them now, they are shown only once.</strong>
            <table className="kv"><tbody>{issued.map((d) => <tr key={d.deviceId}><th>{d.deviceId}</th><td><code className="token">{d.token}</code></td></tr>)}</tbody></table>
            <button className="small-btn" onClick={download}>Download JSON (works with the simulator)</button>
          </div>
        )}
        <GroupsPanel ev={ev} devices={devices} onChange={load} />
        <table className="grid card">
          <thead><tr><th>Device</th><th>Token</th><th>Location</th><th>Status</th><th /></tr></thead>
          <tbody>{devices.map((d) => (
            <tr key={d.deviceId}>
              <td><strong>{d.deviceId}</strong><div className="muted small">{d.name}{d.devEui && <> · DevEUI <code>{d.devEui}</code></>}{d.groups?.length > 0 && <> · {d.groups.join(', ')}</>}</div></td>
              <td><code>{d.tokenPrefix}…</code></td>
              <td className="small">{d.location ? `${d.location.lat}, ${d.location.lon}` : '—'}</td>
              <td>{d.revokedAt ? <span className="badge state-failed">revoked</span> : <span className="badge state-active">active</span>}</td>
              <td className="nowrap">
                {canEdit(ev) && !d.revokedAt && <button className="ghost small-btn" onClick={() => act(d.deviceId, 'revoke')}>Revoke</button>}
                {canEdit(ev) && <button className="ghost small-btn" onClick={() => act(d.deviceId, 'rotate')}>{d.revokedAt ? 'Reissue' : 'Rotate'}</button>}
                {canEdit(ev) && <button className="ghost small-btn" onClick={() => setDiag(d.deviceId)} data-testid={`diagnose-${d.deviceId}`}>Diagnose</button>}
              </td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      <div>
        {canEdit(ev) && <form className="card form" onSubmit={add}>
          <h3>Register a device</h3>
          <div className="row">
            <label>Device ID<input required value={form.deviceId} onChange={(e) => setForm({ ...form, deviceId: e.target.value })} placeholder="drone-001" /></label>
            <label>Name<input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
          </div>
          <div className="row">
            <label>Fixed lat (optional)<input value={form.lat} onChange={(e) => setForm({ ...form, lat: e.target.value })} /></label>
            <label>Fixed lon<input value={form.lon} onChange={(e) => setForm({ ...form, lon: e.target.value })} /></label>
            <label>LoRaWAN DevEUI<input placeholder="optional, 16 hex" value={form.devEui} onChange={(e) => setForm({ ...form, devEui: e.target.value })} /></label>
          </div>
          <button>Register</button>
        </form>}
        <div className="card form">
          <h3>Bulk register from CSV</h3>
          <input type="file" accept=".csv,text/csv" onChange={async (e) => { const f = e.target.files?.[0]; if (f) setCsv(await f.text()); }} />
          <textarea rows={6} value={csv} onChange={(e) => setCsv(e.target.value)} className="mono" />
          <button onClick={upload}>Upload CSV</button>
          {msg && <p className="error small">{msg}</p>}
        </div>
      </div>
    </div>
    </>
  );
}

const RULE_KINDS: [string, string][] = [
  ['threshold', 'Numeric threshold'], ['condition', 'Field condition'], ['offline', 'Device offline'],
  ['dwell', 'Time in zone'], ['proximity', 'Near another device'],
];
const ALERT_VIEWS: [string, string][] = [['current', 'Current'], ['acknowledged', 'Acknowledged'], ['resolved', 'Resolved'], ['historical', 'Historical'], ['', 'All']];

export function ruleSummary(r: any): string {
  switch (r.kind) {
    case 'threshold': return `${r.field} ${r.op} ${r.threshold}`;
    case 'condition': return `${r.field} ${r.op.replace('_', ' ')}${r.value !== null && r.value !== undefined ? ` "${r.value}"` : ''}`;
    case 'offline': return `no report for ${r.durationSeconds} s`;
    case 'dwell': return `inside ${r.geofence ?? 'zone'} for ${r.durationSeconds} s`;
    case 'proximity': return `within ${r.distanceMeters} m of another device`;
    default: return r.kind;
  }
}

/** No-code alert rules (S21, ADR 0027): every rule kind, severity, cooldown, persistence, enable/disable, ack and resolve. */
function AlertsTab({ ev }: { ev: any }) {
  const [rules, setRules] = useState<any[]>([]);
  const [fences, setFences] = useState<any[]>([]);
  const [alerts, setAlerts] = useState<any[]>([]);
  const [view, setView] = useState('current');
  const [fields, setFields] = useState<any[]>([]);
  const blank = { kind: 'threshold', name: '', field: '', op: '>', threshold: '', value: '', durationSeconds: '300', geofenceId: '', distanceMeters: '50', otherGroupId: '', severity: 'warning', cooldownSeconds: '0', persistenceSeconds: '0', target: '' };
  const [form, setForm] = useState(blank);
  const [msg, setMsg] = useState('');
  const [groups, setGroups] = useState<any[]>([]);
  const [deviceKeys, setDeviceKeys] = useState<string[]>([]);
  const editable = canEdit(ev);
  const loadAlerts = (v = view) => api.get(`/api/events/${ev.id}/alerts${v ? `?status=${v}` : ''}`).then((r) => setAlerts(r.alerts), () => {});
  const load = () => {
    api.get(`/api/events/${ev.id}/rules`).then((r) => setRules(r.rules));
    api.get(`/api/events/${ev.id}/geofences`).then((r) => setFences(r.geofences));
    api.get(`/api/events/${ev.id}/groups`).then((r) => setGroups(r.groups), () => {});
    api.get(`/api/events/${ev.id}/devices`).then((r) => setDeviceKeys(r.devices.map((d: any) => d.deviceId)), () => {});
    loadAlerts();
  };
  useEffect(() => {
    load();
    api.get(`/api/events/${ev.id}/schema`).then((r) => setFields(r.schema?.definition.fields ?? []));
  }, [ev.id]);
  useEffect(() => { loadAlerts(view); const t = setInterval(() => loadAlerts(view), 5000); return () => clearInterval(t); }, [view, ev.id]);
  const set = (k: string, v: string) => setForm((f) => ({ ...f, [k]: v }));
  const numeric = fields.filter((f) => f.type === 'number' || f.type === 'integer');
  const condFields = fields.filter((f) => ['string', 'boolean', 'number', 'integer'].includes(f.type));
  const condField = fields.find((f) => f.name === form.field);
  const condOps = condField?.type === 'boolean' ? ['is_true', 'is_false'] : ['=', '!=', 'contains', 'not_contains'];

  async function addRule(e: React.FormEvent) {
    e.preventDefault();
    const t = form.target.startsWith('g:') ? { groupId: form.target.slice(2) } : form.target.startsWith('d:') ? { deviceId: form.target.slice(2) } : {};
    const base = { kind: form.kind, name: form.name, severity: form.severity, cooldownSeconds: Number(form.cooldownSeconds), persistenceSeconds: Number(form.persistenceSeconds), ...t };
    const byKind: Record<string, object> = {
      threshold: { field: form.field, op: form.op, threshold: Number(form.threshold) },
      condition: { field: form.field, op: form.op, ...(form.op.startsWith('is_') ? {} : { value: form.value }) },
      offline: { durationSeconds: Number(form.durationSeconds) },
      dwell: { geofenceId: form.geofenceId, durationSeconds: Number(form.durationSeconds) },
      proximity: { distanceMeters: Number(form.distanceMeters), ...(form.otherGroupId ? { otherGroupId: form.otherGroupId } : {}) },
    };
    try { await api.post(`/api/events/${ev.id}/rules`, { ...base, ...byKind[form.kind] }); setMsg(''); setForm({ ...blank, kind: form.kind }); load(); } catch (err) { setMsg(errorText(err)); }
  }
  async function act(a: any, action: 'acknowledge' | 'resolve') {
    try { await api.post(`/api/events/${ev.id}/alerts/${a.id}/${action}`, {}); loadAlerts(); } catch (err) { setMsg(errorText(err)); }
  }
  const toggle = async (r: any) => { await api.patch(`/api/events/${ev.id}/rules/${r.id}`, { active: !r.active }); load(); };

  return (
    <div className="grid-2">
      <div className="card">
        <div className="row between"><h3>Alerts</h3>
          <div className="seg" role="tablist" aria-label="Alert status">{ALERT_VIEWS.map(([v, l]) => (
            <button key={v} role="tab" aria-selected={view === v} className={view === v ? 'seg-btn active' : 'seg-btn'} onClick={() => setView(v)} data-testid={`alerts-view-${v || 'all'}`}>{l}</button>))}</div>
        </div>
        {view === 'historical' && <p className="muted small">Raised from delayed data (received long after it was measured). Recorded for analysis, never shown as current.</p>}
        <ul className="alerts" data-testid="alert-list">{alerts.map((a) => (
          <li key={a.id} className={`alert sev-${a.severity} ${a.historical ? 'historical' : ''} status-${a.status}`}>
            <span className="small"><span className={`badge sev ${a.severity}`}>{a.severity}</span> <span className="badge">{a.kind.replace('_', ' ')}</span>{a.historical && <span className="badge">historical</span>} {a.message}
              <br /><span className="muted">{a.status === 'acknowledged' ? `acknowledged by ${a.acknowledgedBy} ${relative(a.acknowledgedAt)}` : a.status === 'resolved' ? `resolved (${(a.resolution ?? '').replace('_', ' ')}) ${relative(a.resolvedAt)}` : 'open'}</span></span>
            <span className="muted small right">{fmt(a.measuredAt, ev.timezone)}
              {editable && a.status === 'open' && !a.historical && <><br /><button className="ghost small-btn" onClick={() => act(a, 'acknowledge')}>Acknowledge</button></>}
              {editable && a.status !== 'resolved' && <button className="ghost small-btn" onClick={() => act(a, 'resolve')}>Resolve</button>}</span>
          </li>))}
          {alerts.length === 0 && <li className="muted small">{view === 'current' ? 'No current alerts.' : 'None.'}</li>}</ul>
      </div>
      <div>
        <div className="card">
          <h3>Rules</h3>
          <ul className="rules small" data-testid="rule-list">{rules.map((r) => (
            <li key={r.id} className={r.active ? '' : 'muted'}>
              <span className={`badge sev ${r.severity}`}>{r.severity}</span> <strong>{r.name}</strong>: <code>{ruleSummary(r)}</code>{' '}
              <span className="muted">{r.target?.group ? `group ${r.target.group}` : r.target?.deviceId ? `device ${r.target.deviceId}` : 'all devices'}
                {r.persistenceSeconds ? ` · holds ${r.persistenceSeconds} s` : ''}{r.cooldownSeconds ? ` · cooldown ${r.cooldownSeconds} s` : ''}</span>
              {editable && <span className="right nowrap">
                <label className="check small"><input type="checkbox" checked={r.active} onChange={() => toggle(r)} aria-label={`Enable rule ${r.name}`} /> on</label>
                <button type="button" className="ghost small-btn" aria-label={`Delete rule ${r.name}`} onClick={async () => { await api.del(`/api/events/${ev.id}/rules/${r.id}`); load(); }}>×</button></span>}
            </li>))}
            {rules.length === 0 && <li className="muted">No rules yet. Geofence entry and exit always raise informational alerts.</li>}</ul>
        </div>
        {editable && <form className="card form" onSubmit={addRule} data-testid="rule-form">
          <h3>New rule</h3>
          <div className="row">
            <label>Type<select value={form.kind} onChange={(e) => setForm({ ...blank, kind: e.target.value, op: e.target.value === 'condition' ? '=' : '>' })} data-testid="rule-kind">{RULE_KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
            <label>Name<input required value={form.name} onChange={(e) => set('name', e.target.value)} placeholder="Low battery" /></label>
          </div>
          {form.kind === 'threshold' && <div className="row">
            <label>Field<select required value={form.field} onChange={(e) => set('field', e.target.value)}><option value="">—</option>{numeric.map((f) => <option key={f.name} value={f.name}>{f.label || f.name}{f.unit ? ` (${f.unit})` : ''}</option>)}</select></label>
            <label>Op<select value={form.op} onChange={(e) => set('op', e.target.value)}>{['>', '>=', '<', '<='].map((o) => <option key={o}>{o}</option>)}</select></label>
            <label>Value<input required type="number" step="any" value={form.threshold} onChange={(e) => set('threshold', e.target.value)} /></label>
          </div>}
          {form.kind === 'condition' && <div className="row">
            <label>Field<select required value={form.field} onChange={(e) => { const f = fields.find((x) => x.name === e.target.value); setForm((p) => ({ ...p, field: e.target.value, op: f?.type === 'boolean' ? 'is_true' : '=', value: '' })); }}><option value="">—</option>{condFields.map((f) => <option key={f.name} value={f.name}>{f.label || f.name}</option>)}</select></label>
            <label>Condition<select value={form.op} onChange={(e) => set('op', e.target.value)}>{condOps.map((o) => <option key={o} value={o}>{o.replace('_', ' ')}</option>)}</select></label>
            {!form.op.startsWith('is_') && (condField?.enum
              ? <label>Value<select required value={form.value} onChange={(e) => set('value', e.target.value)}><option value="">—</option>{condField.enum.map((v: string) => <option key={v}>{v}</option>)}</select></label>
              : <label>Value<input required value={form.value} onChange={(e) => set('value', e.target.value)} /></label>)}
          </div>}
          {(form.kind === 'offline' || form.kind === 'dwell') && <div className="row">
            {form.kind === 'dwell' && <label>Zone<select required value={form.geofenceId} onChange={(e) => set('geofenceId', e.target.value)}><option value="">—</option>{fences.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></label>}
            <label>{form.kind === 'offline' ? 'Silent for (s)' : 'Inside for (s)'}<input required type="number" min={form.kind === 'offline' ? 10 : 1} value={form.durationSeconds} onChange={(e) => set('durationSeconds', e.target.value)} /></label>
          </div>}
          {form.kind === 'proximity' && <div className="row">
            <label>Distance (m)<input required type="number" min={1} step="any" value={form.distanceMeters} onChange={(e) => set('distanceMeters', e.target.value)} /></label>
            <label>Other devices<select value={form.otherGroupId} onChange={(e) => set('otherGroupId', e.target.value)}><option value="">Any device</option>{groups.map((g) => <option key={g.id} value={g.id}>Group {g.name}</option>)}</select></label>
          </div>}
          <div className="row">
            <label>Severity<select value={form.severity} onChange={(e) => set('severity', e.target.value)}>{['info', 'warning', 'critical'].map((s) => <option key={s}>{s}</option>)}</select></label>
            {form.kind !== 'offline' && <label title="The condition must hold this long (measured time) before an alert is raised">Holds for (s)<input type="number" min={0} value={form.persistenceSeconds} onChange={(e) => set('persistenceSeconds', e.target.value)} /></label>}
            <label title="Minimum time between two alerts from this rule for one device">Cooldown (s)<input type="number" min={0} value={form.cooldownSeconds} onChange={(e) => set('cooldownSeconds', e.target.value)} /></label>
          </div>
          <label>Applies to<select value={form.target} onChange={(e) => set('target', e.target.value)} data-testid="rule-target">
            <option value="">All devices</option>
            {groups.length > 0 && <optgroup label="Groups">{groups.map((g) => <option key={g.id} value={`g:${g.id}`}>{g.name}</option>)}</optgroup>}
            {deviceKeys.length > 0 && <optgroup label="Devices">{deviceKeys.map((d) => <option key={d} value={`d:${d}`}>{d}</option>)}</optgroup>}
          </select></label>
          <button>Add rule</button>{msg && <p className="error small">{msg}</p>}
        </form>}
        <div className="card">
          <h3>Geofences</h3>
          <p className="muted small">Draw polygons on the Map tab. Entering or leaving raises an informational alert; add a "Time in zone" rule for dwell alerts.</p>
          <ul className="small">{fences.map((g) => <li key={g.id}>{g.name} {editable && <button className="ghost small-btn" onClick={async () => { await api.del(`/api/events/${ev.id}/geofences/${g.id}`); load(); }}>×</button>}</li>)}</ul>
        </div>
      </div>
    </div>
  );
}

function DataTab({ ev }: { ev: any }) {
  const [rejected, setRejected] = useState<any[]>([]);
  useEffect(() => { api.get(`/api/events/${ev.id}/rejected`).then((r) => setRejected(r.rejected)); }, [ev.id]);
  const curl = `curl -X POST ${ev.ingestUrl} \\
  -H "Authorization: Bearer <device token>" \\
  -H "Content-Type: application/json" \\
  -d '{"message_id":"drone-001-0001","device_id":"drone-001","timestamp":"${new Date().toISOString()}","latitude":${ev.mapCenter.lat},"longitude":${ev.mapCenter.lon},"battery":78}'`;
  return (
    <>
    <InspectorPanel ev={ev} />
    <div className="grid-2">
      <div className="card">
        {canEdit(ev) ? <>
          <h3>Export research data</h3>
          <p className="muted small">Exports are generated on demand and never stored on the server.</p>
          <p><a className="button" href={`/api/events/${ev.id}/export.jsonl`}>Raw JSONL (original payloads + envelope)</a></p>
          <p><a className="button ghost" href={`/api/events/${ev.id}/export.csv`}>CSV (schema columns + extra_json)</a></p>
          <p><a className="button ghost" href={`/api/events/${ev.id}/export.geojson`}>GeoJSON (measured positions)</a></p>
          <ArchivePanel ev={ev} />
          <LorawanPanel ev={ev} />
        </> : <p className="muted small">Raw data exports, archives and network-server integrations are available to the event owner and administrators. Generated PDF reports are on the Reports tab.</p>}
        <h3>Event address</h3>
        <p className="small"><a href={ev.eventUrl}>{ev.eventUrl}</a> <span className="muted">(device endpoints below live on this host; it opens this dashboard for you)</span></p>
        <h3>Send telemetry</h3>
        <p className="muted small">HTTPS REST. A 200 response with <code>accepted</code> means the message is durably stored. Re-sending the same <code>message_id</code> is safe (reported as <code>duplicate</code>). Batch up to 500 with <code>{'{"messages": [...]}'}</code>.</p>
        <pre className="mono small" tabIndex={0} role="region" aria-label="Example request">{curl}</pre>
        <h3>Send telemetry over MQTT</h3>
        <table className="kv"><tbody>
          <tr><th>Broker</th><td><code>{ev.mqtt.url}</code> · TLS <code>{ev.mqtt.tlsUrl}</code></td></tr>
          <tr><th>Username</th><td><code>{ev.mqtt.username}</code></td></tr>
          <tr><th>Password</th><td>the device token</td></tr>
          <tr><th>Publish</th><td><code>{ev.mqtt.telemetryTopic}</code></td></tr>
          <tr><th>Results</th><td><code>{ev.mqtt.ackTopic}</code></td></tr>
        </tbody></table>
        <p className="muted small">Use QoS 1: the PUBACK is sent only after the data is durably stored. Same payload format as REST. Retained messages are refused.</p>
        <h3>Send telemetry over WebSocket</h3>
        <table className="kv"><tbody>
          <tr><th>URL</th><td><code>{ev.websocketUrl}</code></td></tr>
          <tr><th>Auth</th><td><code>Authorization: Bearer &lt;device token&gt;</code>, or first frame <code>{'{"type":"auth","token":"…"}'}</code></td></tr>
          <tr><th>Send</th><td><code>{'{"type":"telemetry","ref":"r1","messages":[…]}'}</code></td></tr>
          <tr><th>Result</th><td><code>{'{"type":"ack","ref":"r1","accepted":…}'}</code></td></tr>
        </tbody></table>
        <p className="muted small">The <code>ack</code> is sent only after the data is durably stored; frames are acknowledged in order. If the connection drops before an ack, reconnect and resend: duplicates are detected by <code>message_id</code>.</p>
        <p className="muted small">Simulator: <code>docker compose --profile sim run --rm simulator --event {ev.slug} --device drone-001:&lt;token&gt; [--protocol mqtt|ws]</code></p>
      </div>
      <div className="card">
        <h3>Rejected messages <span className="muted small">(latest 100)</span></h3>
        <ul className="recent">{rejected.map((r) => <li key={r.id} className="small"><span className="error">{(r.errors as string[]).join('; ')}</span><br /><code>{JSON.stringify(r.payload).slice(0, 160)}</code></li>)}
          {rejected.length === 0 && <li className="muted small">None.</li>}</ul>
      </div>
    </div>
    </>
  );
}

/** Clears preflight test telemetry only (S20); research data measured after the start is never touched. */
function PreflightClear({ ev }: { ev: any }) {
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  async function clear() {
    if (!window.confirm('Delete all preflight test telemetry (measured before the event start), plus alerts and rejected messages from preflight? Research data is not affected.')) return;
    setBusy(true);
    try {
      const r = await api.post(`/api/events/${ev.id}/preflight/clear`, { confirm: 'clear-test-data' });
      setMsg(`Removed ${r.cleared.telemetry} test messages, ${r.cleared.alerts} alerts and ${r.cleared.rejected} rejected messages.`);
    } catch (e) { setMsg(errorText(e)); } finally { setBusy(false); }
  }
  return (
    <div className="card">
      <h3>Preflight test data</h3>
      <p className="small muted">Messages measured before the event start ({fmt(ev.startsAt, ev.timezone)}) are flagged as test data. Clear them before the experiment so analytics and exports start clean. Only data measured before the start is removed.</p>
      <button className="ghost" data-testid="clear-preflight" disabled={busy} onClick={clear}>{busy ? 'Clearing…' : 'Clear preflight test data'}</button>
      {msg && <p className="small" data-testid="clear-preflight-result">{msg}</p>}
    </div>
  );
}

function DangerZone({ ev, onDone }: { ev: any; onDone: () => void }) {
  const [confirm, setConfirm] = useState('');
  const [msg, setMsg] = useState('');
  async function destroy() {
    try { await api.post(`/api/events/${ev.id}/destroy`, { confirmSlug: confirm }); onDone(); } catch (e) { setMsg(errorText(e)); }
  }
  return (
    <div className="card danger">
      <h3>Destroy this event now</h3>
      <p className="small">Permanently removes the event's database, worker, network and volume, revokes every device credential and stops ingestion. Download your exports first. This cannot be undone.</p>
      <div className="row">
        <input placeholder={`Type "${ev.slug}" to confirm`} value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        <button className="danger-btn" disabled={confirm !== ev.slug} onClick={destroy}>Destroy event</button>
      </div>
      {msg && <p className="error small">{msg}</p>}
    </div>
  );
}

function Receipt({ ev }: { ev: any }) {
  const r = ev.deletionReceipt;
  if (!r) return <div className="card notice">Destroying the event environment and verifying removal…</div>;
  return (
    <div className="card" data-testid="receipt">
      <h3>Deletion receipt</h3>
      <p className="small muted">Issued {fmt(r.issuedAt)} · trigger: {r.trigger.replace('_', ' ')} · completed in {r.durationMs} ms</p>
      <table className="grid"><thead><tr><th>Step</th><th>Resource</th><th>Verified</th><th>At</th></tr></thead>
        <tbody>{r.steps.map((s: any, i: number) => <tr key={i}><td className="small">{s.step}</td><td><code className="small">{s.resource}</code></td><td>{s.verified ? '✓' : '✗'}</td><td className="small">{fmt(s.at)}</td></tr>)}</tbody></table>
      <h4>Retained</h4><ul className="small">{r.retained.map((x: string) => <li key={x}>{x}</li>)}</ul>
      <h4>Notes</h4><ul className="small muted">{r.notes.map((x: string) => <li key={x}>{x}</li>)}</ul>
      {r.signature && <ReceiptVerify receipt={r} />}
    </div>
  );
}

/** Signed receipts (S20): verify against the published key, and download the signed JSON. */
function ReceiptVerify({ receipt }: { receipt: any }) {
  const [valid, setValid] = useState<boolean | null>(null);
  const { issuedAt, ...signed } = receipt;
  useEffect(() => { api.post('/api/receipts/verify', signed).then((r) => setValid(r.valid), () => setValid(null)); }, [receipt.signature?.value]);
  const href = `data:application/json;charset=utf-8,${encodeURIComponent(JSON.stringify(signed, null, 2))}`;
  return (
    <p className="small" data-testid="receipt-signature">
      Signed ({receipt.signature.alg}, key {receipt.signature.keyId}): {valid === null ? 'checking…' : valid ? <strong>signature valid</strong> : <strong className="error">signature invalid</strong>}
      {' · '}<a href={href} download={`deletion-receipt-${receipt.slug}.json`}>Download signed receipt</a>
      {' · '}<a href="/api/receipts/public-key" target="_blank" rel="noreferrer">Public key</a>
    </p>
  );
}

/** Complete event archive (ADR 0015): everything in open formats, built by the event worker. */
function ArchivePanel({ ev }: { ev: any }) {
  const [list, setList] = useState<any[]>([]);
  const [msg, setMsg] = useState('');
  const load = () => api.get(`/api/events/${ev.id}/archives`).then((r) => setList(r.archives), (e) => setMsg(errorText(e)));
  const busy = list.some((a) => a.status === 'pending' || a.status === 'running');
  useEffect(() => { load(); }, [ev.id]);
  useEffect(() => { if (!busy) return; const t = setInterval(load, 1000); return () => clearInterval(t); }, [busy]);
  const request = async () => { try { await api.post(`/api/events/${ev.id}/archives`, {}); setMsg(''); load(); } catch (e) { setMsg(errorText(e)); } };
  return (
    <div className="archive">
      <h3>Complete event archive</h3>
      <p className="muted small">One zip with every accepted message (JSONL with original payloads, CSV, Parquet, GeoJSON), devices, schemas, geofences, alerts, annotations, analytics, the PDF report, charts, rejected-payload diagnostics and a manifest with SHA-256 checksums. Built by this event's worker; downloadable for 24 hours.</p>
      <p><button data-testid="request-archive" onClick={request} disabled={busy}>{busy ? 'Building…' : 'Build archive'}</button></p>
      {msg && <p className="error small">{msg}</p>}
      <ul className="recent" data-testid="archives">
        {list.map((a) => (
          <li key={a.id} className="small report-row">
            <span>#{a.id} · {new Date(a.requestedAt).toLocaleString()}</span>
            {a.status === 'done' ? (
              <span className="right">{(a.bytes / 1048576).toFixed(a.bytes > 10485760 ? 0 : 2)} MB · {a.fileCount} files · expires {new Date(a.expiresAt).toLocaleString()} ·{' '}
                <a href={`/api/events/${ev.id}/archives/${a.id}.zip`}>Download</a><br /><code className="muted" title="SHA-256 of the zip">{a.sha256.slice(0, 16)}…</code></span>
            ) : a.status === 'failed' || a.status === 'expired' ? <span className="muted right">{a.status}{a.error ? `: ${a.error}` : ''}</span>
              : <span className="muted right">{a.status}{a.progress ? ` · ${a.progress}` : ''}…</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** LoRaWAN network-server integrations (ADR 0016): webhook URL + token, status, setup steps. */
function LorawanPanel({ ev }: { ev: any }) {
  const [list, setList] = useState<any[]>([]);
  const [form, setForm] = useState({ kind: 'ttn', name: '', decoder: 'network' });
  const [issued, setIssued] = useState<{ name: string; token: string } | null>(null);
  const [msg, setMsg] = useState('');
  const load = () => api.get(`/api/events/${ev.id}/integrations`).then((r) => setList(r.integrations), (e) => setMsg(errorText(e)));
  useEffect(() => { load(); }, [ev.id]);
  const create = async () => {
    try {
      const r = await api.post(`/api/events/${ev.id}/integrations`, { ...form, name: form.name || (form.kind === 'ttn' ? 'The Things Stack' : 'ChirpStack') });
      setIssued({ name: r.integration.name, token: r.token }); setMsg(''); load();
    } catch (e) { setMsg(errorText(e)); }
  };
  const act = async (id: string, what: 'revoke' | 'rotate') => {
    try { const r = await api.post(`/api/events/${ev.id}/integrations/${id}/${what}`); if (r.token) setIssued({ name: r.integration.name, token: r.token }); load(); } catch (e) { setMsg(errorText(e)); }
  };
  return (
    <div className="archive" data-testid="lorawan">
      <h3>LoRaWAN network servers</h3>
      <p className="muted small">Conspectus receives uplinks from your network server's HTTP integration (it is not a network server itself). Register each device's <strong>DevEUI</strong> on the Devices tab; uplinks are matched to devices by DevEUI. Decoding happens in your network server's payload formatter, or with the built-in Cayenne LPP decoder.</p>
      <div className="row wrap">
        <label>Network server<select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}><option value="ttn">The Things Stack (v3)</option><option value="chirpstack">ChirpStack (v4)</option></select></label>
        <label>Decoder<select value={form.decoder} onChange={(e) => setForm({ ...form, decoder: e.target.value })}><option value="network">Network server decoded payload</option><option value="cayenne-lpp">Cayenne LPP (built in)</option><option value="none">None (raw payload only)</option></select></label>
        <label>Name<input value={form.name} placeholder="optional" onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
        <button className="small-btn" data-testid="create-integration" onClick={create}>Add integration</button>
      </div>
      {issued && <p className="small notice-inline">Token for <strong>{issued.name}</strong> (shown once): <code className="token" data-testid="integration-token">{issued.token}</code></p>}
      {msg && <p className="error small">{msg}</p>}
      {list.map((i) => (
        <div key={i.id} className="card integration small">
          <div className="report-row"><strong>{i.name}</strong> <span className="badge">{i.kind === 'ttn' ? 'The Things Stack' : 'ChirpStack'}</span> <span className="badge">{i.decoder}</span>
            {i.revokedAt ? <span className="badge state-failed">revoked</span> : <span className="badge state-active">active</span>}
            <span className="right"><button className="ghost small-btn" onClick={() => act(i.id, 'rotate')}>Rotate token</button> {!i.revokedAt && <button className="ghost small-btn" onClick={() => act(i.id, 'revoke')}>Revoke</button>}</span></div>
          <table className="kv"><tbody>
            <tr><th>Webhook URL</th><td><code>{i.webhookUrl}{i.kind === 'chirpstack' ? '' : ''}</code></td></tr>
            <tr><th>Header</th><td><code>Authorization: Bearer {i.tokenPrefix}…</code></td></tr>
            <tr><th>Status</th><td>{i.lastSeenAt ? <>last uplink {new Date(i.lastSeenAt).toLocaleString()} · {i.accepted} accepted · {i.rejected} rejected · {i.ignored} ignored</> : 'no uplinks yet'}{i.lastError && <div className="error">Last problem: {i.lastError}</div>}</td></tr>
          </tbody></table>
          <details><summary>Setup steps</summary>{i.kind === 'ttn' ? (
            <ol><li>In The Things Stack Console, open your application → Integrations → Webhooks → Add webhook → Custom webhook.</li>
              <li>Webhook format <code>JSON</code>; Base URL <code>{i.webhookUrl}</code>; leave paths empty except <em>Uplink message</em> (enable it, path empty).</li>
              <li>Additional headers: <code>Authorization</code> = <code>Bearer &lt;token&gt;</code>.</li>
              <li>{i.decoder === 'network' ? 'Set an uplink payload formatter (e.g. CayenneLPP or your JavaScript decoder) in the application or device.' : i.decoder === 'cayenne-lpp' ? 'Devices must send Cayenne LPP payloads; Conspectus decodes them.' : 'Only the raw payload (base64) and radio metadata are stored.'}</li></ol>
          ) : (
            <ol><li>In ChirpStack, open the application → Integrations → HTTP → Add.</li>
              <li>Payload encoding <code>JSON</code>; Event endpoint URL <code>{i.webhookUrl}</code> (ChirpStack appends <code>?event=up</code>; other events are ignored).</li>
              <li>Headers: <code>Authorization</code> = <code>Bearer &lt;token&gt;</code>.</li>
              <li>{i.decoder === 'network' ? 'Configure a codec on the device profile so uplinks carry a decoded object.' : i.decoder === 'cayenne-lpp' ? 'Devices must send Cayenne LPP payloads; Conspectus decodes them.' : 'Only the raw payload (base64) and radio metadata are stored.'}</li></ol>
          )}<p className="muted">Each uplink also stores radio metadata (lora_rssi, lora_snr, lora_gateways, lora_f_cnt, lora_f_port, lora_sf). If your schema rejects unknown fields, add these or switch to "keep extra fields".</p></details>
        </div>
      ))}
    </div>
  );
}

/** Event team (ADR 0017): owner invites, changes roles and revokes; administrators can view. */
function TeamTab({ ev }: { ev: any }) {
  const [team, setTeam] = useState<any>(null);
  const [audit, setAudit] = useState<any[]>([]);
  const [form, setForm] = useState({ email: '', role: 'observer' });
  const [msg, setMsg] = useState('');
  const owner = isOwner(ev);
  const load = () => {
    api.get(`/api/events/${ev.id}/members`).then(setTeam, (e) => setMsg(errorText(e)));
    if (owner) api.get(`/api/events/${ev.id}/audit`).then((r) => setAudit(r.entries), () => {});
  };
  useEffect(() => { load(); }, [ev.id]);
  const invite = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const r = await api.post(`/api/events/${ev.id}/members`, form);
      setMsg(r.emailSent ? `Invitation sent to ${form.email}.` : `${form.email} now has access${r.emailSent === false ? ' (no email was sent)' : ''}.`);
      setForm({ email: '', role: form.role }); load();
    } catch (err) { setMsg(errorText(err)); }
  };
  const setRole = async (email: string, role: string) => { try { await api.patch(`/api/events/${ev.id}/members/${encodeURIComponent(email)}`, { role }); load(); } catch (e) { setMsg(errorText(e)); } };
  const remove = async (email: string) => { try { await api.del(`/api/events/${ev.id}/members/${encodeURIComponent(email)}`); setMsg(`Access removed for ${email}.`); load(); } catch (e) { setMsg(errorText(e)); } };
  return (
    <div className="grid-2">
      <div className="card">
        <h3>Team</h3>
        <table className="kv data-table small" data-testid="team"><thead><tr><th>Email</th><th>Role</th><th>Signed in</th><th /></tr></thead><tbody>
          <tr><th>{team?.owner}</th><td>owner</td><td>yes</td><td /></tr>
          {(team?.members ?? []).map((m: any) => (
            <tr key={m.email}><th>{m.email}</th>
              <td>{owner ? <select value={m.role} onChange={(e) => setRole(m.email, e.target.value)} aria-label={`Role for ${m.email}`}><option value="admin">administrator</option><option value="observer">observer</option></select> : m.role}</td>
              <td>{m.hasSignedIn ? 'yes' : <span className="muted">not yet</span>}</td>
              <td>{owner && <button className="ghost small-btn" onClick={() => remove(m.email)}>Remove</button>}</td></tr>
          ))}
        </tbody></table>
        {!owner && <p className="muted small">Only the owner can change the team.</p>}
        {msg && <p className="small" data-testid="team-msg">{msg}</p>}
        <LocationSharing ev={ev} owner={owner} />
      </div>
      {owner && (
        <div>
          <form className="card form" onSubmit={invite}>
            <h3>Invite a collaborator</h3>
            <label>Email<input type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></label>
            <label>Role<select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
              <option value="observer">Observer: view the map, playback, analytics, alerts and reports</option>
              <option value="admin">Administrator: everything except team and destroying the event</option>
            </select></label>
            <button data-testid="invite">Invite</button>
            <p className="muted small">They sign in with this email (a one-time code is sent at sign-in). Access applies immediately and can be removed at any time.</p>
          </form>
          <div className="card"><h3>Audit log</h3><ul className="recent small" data-testid="audit">{audit.map((a, i) => <li key={i}>{new Date(a.at).toLocaleString()} · {a.actor} · <code>{a.action}</code> {a.detail?.email ?? ''}{a.detail?.role ? ` (${a.detail.from ? `${a.detail.from} → ` : ''}${a.detail.role})` : ''}</li>)}</ul></div>
        </div>
      )}
    </div>
  );
}

/** Guest location sharing from the iPhone app (I3, ADR 0041): the owner's switch and who is sharing. */
function LocationSharing({ ev, owner }: { ev: any; owner: boolean }) {
  const [data, setData] = useState<any>(null);
  const [msg, setMsg] = useState('');
  const load = () => api.get(`/api/events/${ev.id}/location-shares`).then(setData, () => {});
  useEffect(() => { load(); }, [ev.id]);
  const toggle = async (allowed: boolean) => {
    try {
      const r = await api.patch(`/api/events/${ev.id}/location-shares`, { allowed });
      setMsg(allowed ? 'Guests can share their location.' : `Location sharing is off${r.stopped ? `; stopped ${r.stopped} share${r.stopped === 1 ? '' : 's'}` : ''}.`);
      load();
    } catch (e) { setMsg(errorText(e)); }
  };
  if (!data) return null;
  const active = data.shares.filter((s: any) => !s.stoppedAt);
  return (
    <div className="location-sharing" data-testid="location-sharing">
      <h3>Phone location</h3>
      <label className="check">
        <input type="checkbox" checked={data.allowed} disabled={!owner} onChange={(e) => toggle(e.target.checked)} data-testid="location-allowed" />
        People on the team can share their phone's location from the Conspectus iPhone app
      </label>
      <p className="muted small">Sharing is opt-in and each person can stop at any time. A phone appears as a device and sends a position at the event's reporting interval while the event is live. Positions already shared stay with the event until it is deleted. Turning this off stops every share.</p>
      {active.length > 0 && (
        <ul className="recent small" data-testid="location-shares">
          {active.map((s: any) => <li key={s.deviceId}><strong>{s.name}</strong> · {s.email} · since {new Date(s.since).toLocaleTimeString()} · <code>{s.deviceId}</code></li>)}
        </ul>
      )}
      {msg && <p className="small">{msg}</p>}
    </div>
  );
}

/** Visibility and IP restrictions (ADR 0018), owner only. */
function AccessSettings({ ev, onSaved }: { ev: any; onSaved: () => void }) {
  const a = ev.access ?? { public: { fields: [], alerts: false }, dashboardCidrs: [], ingestCidrs: [], disclosure: [] };
  const [visibility, setVisibility] = useState(ev.visibility ?? 'private');
  const [fields, setFields] = useState<string[]>(a.public.fields);
  const [alerts, setAlerts] = useState<boolean>(a.public.alerts);
  const [dash, setDash] = useState((a.dashboardCidrs as string[]).join('\n'));
  const [ingest, setIngest] = useState((a.ingestCidrs as string[]).join('\n'));
  const [schemaFields, setSchemaFields] = useState<any[]>([]);
  const [result, setResult] = useState<any>(null);
  const [msg, setMsg] = useState('');
  useEffect(() => { api.get(`/api/events/${ev.id}/schema`).then((r) => setSchemaFields(r.schema?.definition.fields ?? []), () => {}); }, [ev.id]);
  const lines = (s: string) => s.split(/[\n,]/).map((x) => x.trim()).filter(Boolean);
  async function save() {
    try {
      const r = await api.patch(`/api/events/${ev.id}/visibility`, { visibility, public: { fields, alerts }, dashboardCidrs: lines(dash), ingestCidrs: lines(ingest) });
      setResult(r); setMsg('Saved.'); onSaved();
    } catch (e) { setMsg(errorText(e)); }
  }
  const disclosure: string[] = result?.disclosure ?? a.disclosure;
  return (
    <div className="grid-2">
      <div className="card form" data-testid="visibility">
        <h3>Visibility</h3>
        <label className="check"><input type="radio" name="vis" checked={visibility === 'private'} onChange={() => setVisibility('private')} /> Private: only you and your team</label>
        <label className="check"><input type="radio" name="vis" checked={visibility === 'public'} onChange={() => setVisibility('public')} /> Public read-only page{ev.publicUrl && <> at <a href={ev.publicUrl}>{ev.publicUrl}</a></>}</label>
        {visibility === 'public' && (
          <>
            <p className="small">Values shown publicly (positions are always shown):</p>
            <div className="row wrap">{schemaFields.map((f: any) => (
              <label key={f.name} className="check small"><input type="checkbox" checked={fields.includes(f.name)} onChange={(e) => setFields((x) => (e.target.checked ? [...x, f.name] : x.filter((y) => y !== f.name)))} /> {f.label ?? f.name}</label>
            ))}{schemaFields.length === 0 && <span className="muted small">Define a schema to choose fields.</span>}</div>
            <label className="check small"><input type="checkbox" checked={alerts} onChange={(e) => setAlerts(e.target.checked)} /> Show alerts</label>
          </>
        )}
        <div className="card notice small"><strong>{visibility === 'public' ? 'Anyone with the link can see:' : 'If you make this event public, anyone with the link could see:'}</strong>
          <ul className="methods">{disclosure.map((d) => <li key={d}>{d}</li>)}</ul></div>
      </div>
      <div className="card form">
        <h3>IP restrictions</h3>
        <p className="muted small">One IP address or CIDR range per line (for example <code>203.0.113.0/24</code>). Empty means no restriction.{result?.yourIp && <> Your address: <code>{result.yourIp}</code>.</>}</p>
        <label>Dashboard and public page<textarea rows={3} value={dash} onChange={(e) => setDash(e.target.value)} placeholder="unrestricted" /></label>
        <label>Device ingestion (REST, WebSocket, MQTT, LoRaWAN webhooks)<textarea rows={3} value={ingest} onChange={(e) => setIngest(e.target.value)} placeholder="unrestricted" /></label>
        <p className="muted small">The dashboard list applies to everyone, including you; saving a list that excludes your current address is refused. LoRaWAN webhooks come from your network server's addresses.</p>
        <button data-testid="save-access" onClick={save}>Save visibility and restrictions</button>
        {msg && <p className="small" data-testid="access-msg">{msg}</p>}
      </div>
    </div>
  );
}

/** Device groups (ADR 0022): create, colour, membership, delete. */
function GroupsPanel({ ev, devices, onChange }: { ev: any; devices: any[]; onChange: () => void }) {
  const [groups, setGroups] = useState<any[]>([]);
  const [name, setName] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [members, setMembers] = useState<string[]>([]);
  const [msg, setMsg] = useState('');
  const load = () => api.get(`/api/events/${ev.id}/groups`).then((r) => setGroups(r.groups), (e) => setMsg(errorText(e)));
  useEffect(() => { load(); }, [ev.id]);
  const edit = canEdit(ev);
  const create = async (e: React.FormEvent) => { e.preventDefault(); try { await api.post(`/api/events/${ev.id}/groups`, { name }); setName(''); load(); onChange(); } catch (err) { setMsg(errorText(err)); } };
  const save = async () => { try { await api.put(`/api/events/${ev.id}/groups/${editing}/devices`, { deviceIds: members }); setEditing(null); load(); onChange(); } catch (err) { setMsg(errorText(err)); } };
  const del = async (id: string) => { try { await api.del(`/api/events/${ev.id}/groups/${id}`); load(); onChange(); } catch (err) { setMsg(errorText(err)); } };
  const recolor = async (id: string, color: string) => { try { await api.patch(`/api/events/${ev.id}/groups/${id}`, { color }); load(); onChange(); } catch (err) { setMsg(errorText(err)); } };
  return (
    <div className="card" data-testid="groups">
      <h3>Groups</h3>
      {groups.length === 0 && <p className="muted small">No groups yet. Groups let you filter the map and playback, target alert rules and compare devices in analytics and reports.</p>}
      <ul className="recent small">{groups.map((g) => (
        <li key={g.id} className="report-row">
          {edit ? <input type="color" value={g.color} onChange={(e) => recolor(g.id, e.target.value)} aria-label={`Colour of ${g.name}`} className="swatch-input" /> : <span className="swatch" style={{ background: g.color }} />}
          <strong>{g.name}</strong> <span className="muted">{g.devices.length} device(s){g.devices.length ? `: ${g.devices.slice(0, 6).join(', ')}${g.devices.length > 6 ? '…' : ''}` : ''}</span>
          {edit && <span className="right"><button className="ghost small-btn" onClick={() => { setEditing(g.id); setMembers(g.devices); }}>Members</button> <button className="ghost small-btn" onClick={() => del(g.id)}>Delete</button></span>}
        </li>
      ))}</ul>
      {editing && (
        <div className="card">
          <p className="small"><strong>Members of {groups.find((g) => g.id === editing)?.name}</strong></p>
          <div className="row wrap small">{devices.map((d: any) => (
            <label key={d.deviceId} className="check"><input type="checkbox" checked={members.includes(d.deviceId)} onChange={(e) => setMembers((m) => (e.target.checked ? [...m, d.deviceId] : m.filter((x) => x !== d.deviceId)))} /> {d.deviceId}</label>
          ))}</div>
          <button className="small-btn" onClick={save} data-testid="save-members">Save members</button> <button className="ghost small-btn" onClick={() => setEditing(null)}>Cancel</button>
        </div>
      )}
      {edit && <form className="row" onSubmit={create}><input placeholder="New group name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} data-testid="group-name" /><button className="small-btn" disabled={!name.trim()}>Add group</button></form>}
      {msg && <p className="error small">{msg}</p>}
    </div>
  );
}

/** Save this event's setup as a reusable template (ADR 0023). */
function SaveTemplate({ ev }: { ev: any }) {
  const [name, setName] = useState('');
  const [msg, setMsg] = useState('');
  const [locations, setLocations] = useState(false);
  async function save() {
    try { const r = await api.post(`/api/events/${ev.id}/save-template`, { name, includeLocations: locations, locationConsent: locations }); setLocations(false); setMsg(`Saved "${r.template.name}": ${r.template.contents.fields} fields, ${r.template.contents.groups} groups, ${r.template.contents.geofences} geofences, ${r.template.contents.rules} rules.`); setName(''); } catch (e) { setMsg(errorText(e)); }
  }
  return (
    <div className="card form" data-testid="save-template">
      <h3>Save as template</h3>
      <p className="muted small">Reuse this event's schema, groups, geofences, alert rules and map view for future events. Devices, data and credentials are not included.</p>
      <label className="check small" data-testid="template-locations"><input type="checkbox" checked={locations} onChange={(e) => setLocations(e.target.checked)} /> Also keep this event's geofences and map location. I understand they will be stored in my account after the event and its data are deleted.</label>
      <div className="row"><input placeholder="Template name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} /><button className="small-btn" disabled={!name.trim()} onClick={save}>Save template</button></div>
      {msg && <p className="small">{msg}</p>}
    </div>
  );
}
