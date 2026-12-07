import { useEffect, useState } from 'react';
import { CSS_THEME, lineChart } from '#shared/charts.ts';
import { api, errorText, fmt, relative } from '../api';
import { AllowancePanel } from './Capacity';

/** S23 setup and operations screens: simulator, live inspector, device history, overview. */

const Svg = ({ svg, testId }: { svg: string; testId?: string }) => <div className="chart" data-testid={testId} dangerouslySetInnerHTML={{ __html: svg }} />;
const canEdit = (ev: any) => ev.role === 'owner' || ev.role === 'admin';

// ---- Simulator ----
const SCENARIOS: [string, string, string][] = [
  ['stationary', 'Stationary sensors', 'Fixed positions around the map centre (weather stations, soil probes)'],
  ['random_walk', 'Random movement', 'Smooth wandering within a radius (animals, people)'],
  ['waypoints', 'Waypoint route', 'Devices follow a closed route at a set speed (patrols, transects)'],
  ['formation', 'Drone formation', 'A leader on the route with followers in a V formation'],
  ['vehicle', 'Vehicles', 'Block circuits with slowdowns at corners'],
];

export function SimulateTab({ ev }: { ev: any }) {
  const [sims, setSims] = useState<any[]>([]);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [f, setF] = useState({ name: 'Simulation', scenario: 'waypoints', deviceCount: '5', intervalSeconds: '10', seed: '', radiusMeters: '300', speedMps: '', batteryDrainPerHour: '10', noise: '0.05', dropoutRate: '0', duplicateRate: '0', invalidRate: '0', geofenceViolations: false, durationMinutes: '' });
  const load = () => api.get(`/api/events/${ev.id}/simulations`).then((r) => setSims(r.simulations), (e) => setMsg(errorText(e)));
  useEffect(() => { load(); const t = setInterval(load, 2000); return () => clearInterval(t); }, [ev.id]);
  const set = (k: string, v: any) => setF((x) => ({ ...x, [k]: v }));
  const num = (v: string) => (v === '' ? undefined : Number(v));
  async function start(e: React.FormEvent) {
    e.preventDefault(); setBusy(true);
    try {
      await api.post(`/api/events/${ev.id}/simulations`, {
        name: f.name, scenario: f.scenario, deviceCount: Number(f.deviceCount), intervalSeconds: Number(f.intervalSeconds), seed: num(f.seed),
        radiusMeters: Number(f.radiusMeters), speedMps: num(f.speedMps), batteryDrainPerHour: Number(f.batteryDrainPerHour), noise: Number(f.noise),
        dropoutRate: Number(f.dropoutRate), duplicateRate: Number(f.duplicateRate), invalidRate: Number(f.invalidRate),
        geofenceViolations: f.geofenceViolations, durationMinutes: num(f.durationMinutes),
      });
      setMsg(''); load();
    } catch (err) { setMsg(errorText(err)); } finally { setBusy(false); }
  }
  const act = async (s: any, a: string) => { try { await api.post(`/api/events/${ev.id}/simulations/${s.id}/${a}`, {}); load(); } catch (err) { setMsg(errorText(err)); } };
  const scen = SCENARIOS.find(([k]) => k === f.scenario);
  return (
    <div className="grid-2">
      <div>
        <div className="card">
          <h3>Simulations</h3>
          <p className="muted small">Simulated devices send telemetry through the same ingestion pipeline as physical devices, under the event's normal limits. They are labelled <span className="badge sim">simulated</span> everywhere, including exports.</p>
          <ul className="recent" data-testid="simulation-list">{sims.map((s) => (
            <li key={s.id} className="sim-row">
              <div><strong>{s.name}</strong> <span className={`badge state-${s.status === 'running' ? 'active' : s.status === 'paused' ? 'preflight' : 'destroyed'}`}>{s.status}</span>
                <div className="muted small">{s.scenario.replace('_', ' ')} · {s.deviceCount} devices every {s.intervalSeconds} s · seed {s.seed}{s.endsAt && s.status !== 'stopped' ? ` · ends ${relative(s.endsAt)}` : ''}{s.stoppedReason ? ` · ${s.stoppedReason}` : ''}</div>
                <div className="small tabular">{s.stats.accepted ?? 0} accepted · {s.stats.duplicates ?? 0} duplicates · {s.stats.rejected ?? 0} rejected{s.stats.buffered ? ` · ${s.stats.buffered} buffered offline` : ''}{s.stats.throttled ? ` · throttled ${s.stats.throttled}×` : ''}</div></div>
              {canEdit(ev) && <div className="nowrap">
                {s.status === 'running' && <button className="ghost small-btn" onClick={() => act(s, 'pause')}>Pause</button>}
                {s.status === 'paused' && <button className="ghost small-btn" onClick={() => act(s, 'resume')}>Resume</button>}
                {s.status !== 'stopped' && <button className="ghost small-btn" onClick={() => act(s, 'stop')}>Stop</button>}
                {s.status === 'stopped' && <button className="ghost small-btn" title="Revoke this simulation's devices to free device slots (their data stays)" onClick={() => act(s, 'remove-devices')}>Remove devices</button>}
              </div>}
            </li>))}
            {sims.length === 0 && <li className="muted small">No simulations yet.</li>}</ul>
        </div>
      </div>
      {canEdit(ev) && <form className="card form" onSubmit={start} data-testid="simulation-form">
        <h3>New simulation</h3>
        <div className="row">
          <label>Name<input value={f.name} onChange={(e) => set('name', e.target.value)} /></label>
          <label>Scenario<select value={f.scenario} onChange={(e) => set('scenario', e.target.value)} data-testid="sim-scenario">{SCENARIOS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        </div>
        <p className="muted small">{scen?.[2]}</p>
        <div className="row">
          <label>Devices<input type="number" min={1} max={100} value={f.deviceCount} onChange={(e) => set('deviceCount', e.target.value)} /></label>
          <label>Every (s)<input type="number" min={10} max={3600} value={f.intervalSeconds} onChange={(e) => set('intervalSeconds', e.target.value)} /></label>
          <label>Radius (m)<input type="number" min={10} value={f.radiusMeters} onChange={(e) => set('radiusMeters', e.target.value)} /></label>
          <label>Speed (m/s)<input type="number" min={0} step="0.5" placeholder="auto" value={f.speedMps} onChange={(e) => set('speedMps', e.target.value)} /></label>
        </div>
        <fieldset className="row"><legend className="small muted">Realism and faults</legend>
          <label title="Battery percentage lost per hour">Battery %/h<input type="number" min={0} max={100} value={f.batteryDrainPerHour} onChange={(e) => set('batteryDrainPerHour', e.target.value)} /></label>
          <label title="Sensor fluctuation, as a share of each field's range">Noise<input type="number" min={0} max={1} step="0.01" value={f.noise} onChange={(e) => set('noise', e.target.value)} /></label>
          <label title="Share of time offline; data is buffered and delivered late">Offline<input type="number" min={0} max={0.9} step="0.05" value={f.dropoutRate} onChange={(e) => set('dropoutRate', e.target.value)} /></label>
          <label title="Share of messages sent twice (same message_id)">Duplicates<input type="number" min={0} max={0.5} step="0.05" value={f.duplicateRate} onChange={(e) => set('duplicateRate', e.target.value)} /></label>
          <label title="Share of deliberately invalid messages">Invalid<input type="number" min={0} max={0.5} step="0.05" value={f.invalidRate} onChange={(e) => set('invalidRate', e.target.value)} /></label>
        </fieldset>
        <div className="row">
          <label className="check small"><input type="checkbox" checked={f.geofenceViolations} onChange={(e) => set('geofenceViolations', e.target.checked)} /> Route through the first geofence</label>
          <label>Seed<input type="number" min={0} placeholder="random" value={f.seed} onChange={(e) => set('seed', e.target.value)} /></label>
          <label>Stop after (min)<input type="number" min={1} placeholder="never" value={f.durationMinutes} onChange={(e) => set('durationMinutes', e.target.value)} /></label>
        </div>
        <button disabled={busy}>{busy ? 'Starting…' : 'Start simulation'}</button>
        {msg && <p className="error small">{msg}</p>}
        <p className="muted small">Uses the current schema and the event's map centre. The same seed reproduces the same data.</p>
      </form>}
    </div>
  );
}

// ---- Live telemetry inspector ----
export function InspectorPanel({ ev }: { ev: any }) {
  const [d, setD] = useState<any>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    if (paused) return;
    const load = () => api.get(`/api/events/${ev.id}/inspector`).then(setD, () => {});
    load(); const t = setInterval(load, 2000); return () => clearInterval(t);
  }, [ev.id, paused]);
  return (
    <section className="card inspector" data-testid="inspector">
      <div className="row between"><h3>Live telemetry inspector</h3>
        <button className="ghost small-btn" onClick={() => setPaused(!paused)} aria-pressed={paused}>{paused ? 'Resume' : 'Pause'}</button></div>
      <div className="grid-2 tight">
        <div>
          <h4>Devices</h4>
          <table className="grid small"><thead><tr><th>Device</th><th>Status</th><th>Last received</th><th>Interval</th><th>10 min</th><th>Via</th></tr></thead>
            <tbody>{(d?.devices ?? []).map((x: any) => (
              <tr key={x.deviceId}>
                <td>{x.deviceId}{x.simulated && <span className="badge sim">sim</span>}</td>
                <td>{x.revoked ? <span className="badge state-failed">revoked</span> : <span className={`dot ${x.online ? 'on' : ''}`} title={x.online ? 'online' : 'offline'} />}{x.lastFailure && <span className="error" title={`${x.lastFailure.reason} via ${x.lastFailure.protocol} ${relative(x.lastFailure.at)}`}> ⚠</span>}</td>
                <td>{x.lastReceivedAt ? relative(x.lastReceivedAt) : 'never'}</td>
                <td className="tabular">{x.meanIntervalSeconds !== null ? `${x.meanIntervalSeconds} s` : '—'}{x.expectedIntervalSeconds ? <span className="muted"> / {x.expectedIntervalSeconds}</span> : ''}</td>
                <td className="tabular">{x.messagesLast10Min}</td>
                <td>{x.lastProtocol ?? '—'}</td>
              </tr>))}</tbody></table>
        </div>
        <div>
          <h4>Messages</h4>
          <ul className="stream" aria-live="off">{(d?.recent ?? []).map((m: any, i: number) => (
            <li key={`${m.kind}-${m.messageId ?? i}-${m.receivedAt}`} className={m.kind}>
              <button className="linkish small" onClick={() => setOpen(open === `${i}` ? null : `${i}`)}>
                <span className={`badge ${m.kind === 'rejected' ? 'state-failed' : 'state-active'}`}>{m.kind}</span> {m.deviceId ?? 'unknown device'} {m.messageId ? <code>{m.messageId}</code> : null}
                <span className="muted"> {relative(m.receivedAt)}{m.kind === 'accepted' && m.delaySeconds > 5 ? ` · ${m.delaySeconds} s delay` : ''}{m.test ? ' · test' : ''}</span>
              </button>
              {m.kind === 'rejected' && <div className="error small">{(m.errors ?? []).join('; ')}</div>}
              {open === `${i}` && m.payload && <pre className="mono small" tabIndex={0} role="region" aria-label="Message payload">{JSON.stringify(m.payload, null, 2)}</pre>}
            </li>))}
            {d && d.recent.length === 0 && <li className="muted small">No messages yet. Use GET /api/v1/ping to test a device token, then send one message.</li>}</ul>
        </div>
      </div>
    </section>
  );
}

// ---- Device history in the map panel ----
export function DeviceHistory({ ev, deviceId, schema, onTrail }: { ev: any; deviceId: string; schema: any; onTrail: (coords: [number, number][]) => void }) {
  const [d, setD] = useState<any>(null);
  const [minutes, setMinutes] = useState(60);
  useEffect(() => {
    let alive = true;
    const load = () => api.get(`/api/events/${ev.id}/devices/${encodeURIComponent(deviceId)}/series?minutes=${minutes}`).then((r) => { if (alive) { setD(r); onTrail(r.trail); } }, () => {});
    load(); const t = setInterval(load, 15000);
    return () => { alive = false; clearInterval(t); onTrail([]); };
  }, [ev.id, deviceId, minutes]);
  if (!d) return <p className="muted small">Loading history…</p>;
  const fields = (schema?.fields ?? []).filter((f: any) => d.series[f.name]?.length && f.visualization !== 'text' && f.visualization !== 'gauge');
  return (
    <div className="device-history" data-testid="device-history">
      <div className="row between"><h4>History</h4>
        <select className="small-input" value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} aria-label="History window">
          {[[15, '15 min'], [60, '1 h'], [360, '6 h'], [1440, '24 h']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
      {fields.length === 0 && <p className="muted small">No numeric history in this window.</p>}
      {fields.map((f: any) => (
        <Svg key={f.name} svg={lineChart({ theme: CSS_THEME, label: f.label ?? f.name, unit: f.unit, height: 110, width: 320, timeZone: ev.timezone,
          points: d.series[f.name].map(([t, v]: [string, number]) => ({ t: new Date(t).getTime(), v })) })} />
      ))}
      {d.alerts.length > 0 && <><h4>Recent alerts</h4><ul className="alerts">{d.alerts.map((a: any) => <li key={a.id} className={`alert sev-${a.severity}`}><span className="small">{a.message}</span><span className="muted small">{fmt(a.measuredAt, ev.timezone)}</span></li>)}</ul></>}
    </div>
  );
}

/** A value with its schema presentation: gauge bars, warning highlight, units. */
export function FieldValue({ f, v }: { f: any; v: unknown }) {
  if (f?.visualization === 'gauge' && typeof v === 'number' && f.min !== undefined && f.max !== undefined) {
    const pct = Math.max(0, Math.min(100, ((v - f.min) / (f.max - f.min)) * 100));
    return <span className="gauge" role="meter" aria-valuemin={f.min} aria-valuemax={f.max} aria-valuenow={v}><span style={{ width: `${pct}%` }} /><em>{v}{f.unit ? ` ${f.unit}` : ''}</em></span>;
  }
  return <>{typeof v === 'object' ? JSON.stringify(v) : String(v)}{f?.unit ? ` ${f.unit}` : ''}</>;
}

// ---- Overview ----
export function OverviewTab({ ev, onTab }: { ev: any; onTab: (t: string) => void }) {
  const [state, setState] = useState<any>(null);
  const [alerts, setAlerts] = useState<any[]>([]);
  const [sims, setSims] = useState<any[]>([]);
  useEffect(() => {
    const load = () => {
      api.get(`/api/events/${ev.id}/state`).then(setState, () => {});
      const rank: Record<string, number> = { critical: 0, warning: 1, info: 2 };
      api.get(`/api/events/${ev.id}/alerts?status=current`).then((r) => setAlerts([...r.alerts].sort((a, b) => (rank[a.severity] ?? 3) - (rank[b.severity] ?? 3) || b.id - a.id)), () => {});
      api.get(`/api/events/${ev.id}/simulations`).then((r) => setSims(r.simulations), () => {});
    };
    load(); const t = setInterval(load, 5000); return () => clearInterval(t);
  }, [ev.id]);
  const devices = state?.devices ?? [];
  const online = devices.filter((d: any) => d.online).length;
  const located = devices.filter((d: any) => d.position).length;
  const critical = alerts.filter((a) => a.severity === 'critical').length;
  const running = sims.filter((s) => s.status === 'running').length;
  return (
    <div className="overview" data-testid="overview">
      <div className="metric-strip">
        <div><span>Devices online</span><strong className="tabular">{online}<small>/{devices.length}</small></strong></div>
        <div><span>With position</span><strong className="tabular">{located}</strong></div>
        <div><span>Messages accepted</span><strong className="tabular">{state?.counts.accepted ?? '—'}</strong></div>
        <div><span>Processing backlog</span><strong className="tabular">{state?.counts.pending ?? '—'}</strong></div>
        <div className={state?.counts.rejected ? 'warn' : ''}><span>Rejected</span><strong className="tabular">{state?.counts.rejected ?? '—'}</strong></div>
        <div className={critical ? 'crit' : alerts.length ? 'warn' : ''}><span>Current alerts</span><strong className="tabular">{alerts.length}{critical ? <small> ({critical} critical)</small> : null}</strong></div>
      </div>
      <AllowancePanel ev={ev} />
      <div className="grid-2">
        <div className="card">
          <h3>Current alerts</h3>
          <ul className="alerts">{alerts.slice(0, 8).map((a) => <li key={a.id} className={`alert sev-${a.severity}`}><span className="small"><span className={`badge sev ${a.severity}`}>{a.severity}</span> {a.message}</span><span className="muted small">{relative(a.measuredAt)}</span></li>)}
            {alerts.length === 0 && <li className="muted small">No current alerts.</li>}</ul>
          <button className="ghost small-btn" onClick={() => onTab('Alerts & rules')}>All alerts and rules →</button>
        </div>
        <div className="card">
          <h3>Getting ready</h3>
          <ol className="checklist small">
            <li className={state && (state.counts.accepted > 0 || devices.length) ? 'done' : ''}><button className="linkish" onClick={() => onTab('Schema')}>Define the telemetry schema</button></li>
            <li className={devices.length ? 'done' : ''}><button className="linkish" onClick={() => onTab('Devices')}>Register or enroll devices</button> ({devices.length})</li>
            <li className={state?.counts.accepted ? 'done' : ''}><button className="linkish" onClick={() => onTab('Data')}>Receive the first message</button> (inspector)</li>
            <li className={alerts.length || running ? 'done' : ''}><button className="linkish" onClick={() => onTab('Alerts & rules')}>Add geofences and alert rules</button></li>
            {canEdit(ev) && <li className={running ? 'done' : ''}><button className="linkish" onClick={() => onTab('Simulate')}>Rehearse with simulated devices</button>{running ? ` (${running} running)` : ''}</li>}
            {ev.state === 'preflight' && canEdit(ev) && <li><button className="linkish" onClick={() => onTab('Settings')}>Clear preflight test data before the start</button></li>}
          </ol>
        </div>
      </div>
    </div>
  );
}
