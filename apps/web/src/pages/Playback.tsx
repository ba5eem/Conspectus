import { useEffect, useMemo, useRef, useState } from 'react';
import { api, errorText } from '../api';
import { MapView } from '../MapView';
import { LatestFetcher, SPEEDS, gapThresholdMs, positionAt, trailUntil, type Point } from '../playback';
import { canEdit } from './EventPage';

/**
 * Historical playback (ADR 0012). Separate tab with an amber banner and amber markers so recorded
 * positions are never mistaken for current ones. Positions between measurements are interpolated
 * only across short gaps and are labelled; longer gaps show the last known position as stale.
 */
const toLocalInput = (ms: number) => {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};
const fromLocalInput = (v: string) => new Date(v).getTime();
const clock = (ms: number) => new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' });
const STATUS_LABEL: Record<string, string> = { measured: 'measured', interpolated: 'interpolated', 'last-known': 'last known', stale: 'no recent data' };

export function PlaybackTab({ ev }: { ev: any }) {
  const [summary, setSummary] = useState<any>(null);
  const [includeTest, setIncludeTest] = useState(false);
  const [from, setFrom] = useState<number | null>(null);
  const [to, setTo] = useState<number | null>(null);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [tracks, setTracks] = useState<any>(null);
  const [alerts, setAlerts] = useState<any[]>([]);
  const [notes, setNotes] = useState<any[]>([]);
  const [fences, setFences] = useState<any[]>([]);
  const [t, setT] = useState<number>(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<number>(60);
  const [selected, setSelected] = useState<string | null>(null);
  const [values, setValues] = useState<any[]>([]);
  const [schema, setSchema] = useState<any>(null);
  const [noteText, setNoteText] = useState('');
  const [groupsList, setGroupsList] = useState<any[]>([]);
  const [error, setError] = useState('');
  const tRef = useRef(t);
  tRef.current = t;

  // Summary sets the default range: first to last measurement.
  useEffect(() => {
    api.get(`/api/events/${ev.id}/history/summary?includeTest=${includeTest}`).then((s) => {
      setSummary(s);
      const first = s.range.first ? new Date(s.range.first).getTime() : new Date(ev.startsAt).getTime();
      const last = s.range.last ? new Date(s.range.last).getTime() : Date.now();
      // Whole seconds, so the 1 s scrubber steps land exactly on the first and last measurements.
      const f = Math.floor(first / 1000) * 1000;
      setFrom(f); setTo(Math.max(Math.ceil(last / 1000) * 1000, f + 1000)); setT(f);
    }, (e) => setError(errorText(e)));
    api.get(`/api/events/${ev.id}/geofences`).then((r) => setFences(r.geofences)).catch(() => {});
    api.get(`/api/events/${ev.id}/schema`).then((r) => setSchema(r.schema?.definition ?? null)).catch(() => {});
    api.get(`/api/events/${ev.id}/groups`).then((r) => setGroupsList(r.groups)).catch(() => {});
  }, [ev.id, includeTest]);

  const visible = useMemo(() => (summary?.devices ?? []).map((d: any) => d.deviceId).filter((d: string) => !hidden.has(d)), [summary, hidden]);
  const deviceParam = hidden.size ? `&devices=${encodeURIComponent(visible.join(','))}` : '';

  useEffect(() => {
    if (from === null || to === null) return;
    if (hidden.size && visible.length === 0) { setTracks({ devices: [], sampled: false }); setAlerts([]); return; }
    const range = `from=${new Date(from).toISOString()}&to=${new Date(to).toISOString()}`;
    Promise.all([
      api.get(`/api/events/${ev.id}/history/tracks?${range}&includeTest=${includeTest}&maxPoints=3000${deviceParam}`),
      api.get(`/api/events/${ev.id}/history/alerts?${range}${deviceParam}`),
      api.get(`/api/events/${ev.id}/annotations`),
    ]).then(([tr, al, an]) => { setTracks(tr); setAlerts(al.alerts); setNotes(an.annotations); setError(''); }, (e) => setError(errorText(e)));
  }, [ev.id, from, to, includeTest, deviceParam]);

  // Play loop: advances t by real elapsed time × speed.
  useEffect(() => {
    if (!playing || to === null) return;
    let raf = 0;
    let last = performance.now();
    const step = (now: number) => {
      const next = tRef.current + (now - last) * speed;
      last = now;
      if (next >= to) { setT(to); setPlaying(false); return; }
      setT(next);
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing, speed, to]);

  // Values at t for every visible device (comparison table): at most one request per 700 ms while
  // playing (150 ms when paused), always for the latest time, and out-of-date responses are dropped (#66).
  const valuesCtx = `${ev.id}|${includeTest}|${deviceParam}`;
  const valuesFetcher = useRef<LatestFetcher<number, any[]> | null>(null);
  if (!valuesFetcher.current) {
    valuesFetcher.current = new LatestFetcher<number, any[]>(
      (at) => api.get(`/api/events/${evIdRef.current}/history/at?t=${new Date(at).toISOString()}&includeTest=${includeTestRef.current}${deviceParamRef.current}`).then((r) => r.devices),
      (devices) => setValues(devices),
    );
  }
  const evIdRef = useRef(ev.id); evIdRef.current = ev.id;
  const includeTestRef = useRef(includeTest); includeTestRef.current = includeTest;
  const deviceParamRef = useRef(deviceParam); deviceParamRef.current = deviceParam;
  useEffect(() => () => valuesFetcher.current?.dispose(), []);
  /** Scrub or jump: in-flight answers for the old time must not overwrite the new one. */
  const seek = (v: number) => { valuesFetcher.current?.reset(); setT(v); };
  useEffect(() => {
    if (!summary || !t) return;
    valuesFetcher.current!.want(t, valuesCtx, playing ? 700 : 150);
  }, [summary, t, playing, valuesCtx]);

  const medians = useMemo(() => Object.fromEntries((summary?.devices ?? []).map((d: any) => [d.deviceId, d.medianIntervalSeconds])), [summary]);
  const frame = useMemo(() => {
    const devs: any[] = [];
    const trails: { deviceId: string; coords: [number, number][] }[] = [];
    for (const d of tracks?.devices ?? []) {
      const pts = d.points as Point[];
      const p = positionAt(pts, t, gapThresholdMs(medians[d.deviceId]));
      if (p) devs.push({ deviceId: d.deviceId, online: true, status: p.status, ageSeconds: p.ageSeconds, position: { lat: p.lat, lon: p.lon, source: 'telemetry' } });
      trails.push({ deviceId: d.deviceId, coords: trailUntil(pts, t, p) });
    }
    return { devs, trails };
  }, [tracks, t, medians]);

  const span = from !== null && to !== null ? Math.max(to - from, 1) : 1;
  const pct = (ms: number) => `${Math.min(100, Math.max(0, ((ms - (from ?? 0)) / span) * 100))}%`;
  const pastAlerts = alerts.filter((a) => new Date(a.measuredAt).getTime() <= t);
  const numericFields = (schema?.fields ?? []).filter((f: any) => (f.type === 'number' || f.type === 'integer') && !['latitude', 'longitude'].includes(f.name) && f.name !== schema?.mapping?.latitude && f.name !== schema?.mapping?.longitude).slice(0, 5);

  async function addNote() {
    if (!noteText.trim()) return;
    try {
      const r = await api.post(`/api/events/${ev.id}/annotations`, { at: new Date(t).toISOString(), text: noteText.trim(), ...(selected ? { deviceId: selected } : {}) });
      setNotes((n) => [...n, r.annotation].sort((a, b) => a.at.localeCompare(b.at))); setNoteText('');
    } catch (e) { setError(errorText(e)); }
  }
  async function delNote(id: number) {
    try { await api.del(`/api/events/${ev.id}/annotations/${id}`); setNotes((n) => n.filter((x) => x.id !== id)); } catch (e) { setError(errorText(e)); }
  }

  if (!summary || from === null || to === null) return <div className="card muted">{error || 'Loading history…'}</div>;
  const noData = !summary.range.first;

  return (
    <div className="playback">
      <div className="playback-banner" data-testid="playback-banner">
        <strong>Playback</strong> · recorded positions at <strong data-testid="playback-time">{clock(t)}</strong>. These are not current positions; switch to the Map tab for live data.
      </div>
      {error && <p className="error small">{error}</p>}
      {noData && <p className="card muted">No telemetry recorded yet{includeTest ? '' : ' (preflight test data hidden)'}.</p>}
      <div className="cop">
        <div className="map-wrap">
          <MapView variant="playback" center={ev.mapCenter} devices={frame.devs} trails={frame.trails} geofences={fences} selected={selected}
            onSelect={setSelected} drawing={false} draft={[]} onDraftPoint={() => {}} />
        </div>
        <aside className="side">
          <div className="controls card">
            <div className="row">
              <button data-testid="play" onClick={() => { if (t >= to) setT(from); setPlaying((p) => !p); }} disabled={noData}>{playing ? 'Pause' : 'Play'}</button>
              <label className="inline">Speed
                <select value={speed} onChange={(e) => setSpeed(Number(e.target.value))}>{SPEEDS.map((s) => <option key={s} value={s}>{s}×</option>)}</select>
              </label>
            </div>
            <div className="scrubber">
              <input type="range" aria-label="Playback time" data-testid="scrubber" min={from} max={to} step={1000} value={Math.round(t)}
                onChange={(e) => { setPlaying(false); seek(Number(e.target.value)); }} />
              <div className="ticks">
                {alerts.map((a) => <button key={`a${a.id}`} className="tick alert-tick" style={{ left: pct(new Date(a.measuredAt).getTime()) }} title={a.message} onClick={() => seek(new Date(a.measuredAt).getTime())} />)}
                {notes.map((n) => <button key={`n${n.id}`} className="tick note-tick" style={{ left: pct(new Date(n.at).getTime()) }} title={n.text} onClick={() => seek(new Date(n.at).getTime())} />)}
              </div>
            </div>
            <div className="dates small">
              <label>From<input type="datetime-local" step={1} value={toLocalInput(from)} onChange={(e) => { const v = fromLocalInput(e.target.value); if (!Number.isNaN(v) && v < to) { setFrom(v); setT(Math.max(t, v)); } }} /></label>
              <label>To<input type="datetime-local" step={1} value={toLocalInput(to)} onChange={(e) => { const v = fromLocalInput(e.target.value); if (!Number.isNaN(v) && v > from) { setTo(v); setT(Math.min(t, v)); } }} /></label>
            </div>
            <label className="check small"><input type="checkbox" checked={includeTest} onChange={(e) => setIncludeTest(e.target.checked)} /> Include preflight test data</label>
            <p className="muted small">Times in your local time zone. Amber dot: measured · pale: interpolated or last known · faded: no recent data.
              {tracks?.sampled && <> Tracks are <strong>sampled</strong> for display (every {Math.max(...tracks.devices.map((d: any) => d.stride))}th point at most); values below are exact.</>}</p>
          </div>

          {groupsList.length > 0 && (
            <div className="group-chips" data-testid="playback-groups">
              <button className={`chip ${hidden.size === 0 ? 'on' : ''}`} onClick={() => setHidden(new Set())}>All</button>
              {groupsList.map((g: any) => <button key={g.id} className="chip" onClick={() => setHidden(new Set((summary.devices as any[]).map((d) => d.deviceId).filter((id: string) => !g.devices.includes(id))))}><span className="swatch" style={{ background: g.color }} />{g.name}</button>)}
            </div>
          )}
          <h4>Devices at this time</h4>
          <table className="kv compare small" data-testid="playback-values"><thead><tr><th>Device</th><th>Last measured</th>{numericFields.map((f: any) => <th key={f.name}>{f.label ?? f.name}</th>)}</tr></thead><tbody>
            {(summary.devices as any[]).map((d) => {
              const v = values.find((x) => x.deviceId === d.deviceId);
              const f = frame.devs.find((x) => x.deviceId === d.deviceId);
              const off = hidden.has(d.deviceId);
              return (
                <tr key={d.deviceId} className={selected === d.deviceId ? 'sel' : ''} onClick={() => setSelected(d.deviceId)}>
                  <th><label className="check"><input type="checkbox" checked={!off} onClick={(e) => e.stopPropagation()} onChange={() => setHidden((h) => { const n = new Set(h); if (n.has(d.deviceId)) n.delete(d.deviceId); else n.add(d.deviceId); return n; })} /> {d.deviceId}</label></th>
                  <td>{off ? '—' : v?.previous ? <>{Math.round(v.previous.ageSeconds)} s ago{f && f.status !== 'measured' ? <span className="muted"> · {STATUS_LABEL[f.status]}</span> : null}</> : <span className="muted">no data yet</span>}</td>
                  {numericFields.map((fl: any) => {
                    const x = off ? undefined : v?.previous?.values?.[fl.name];
                    const warn = typeof x === 'number' && ((fl.warningMax !== undefined && x > fl.warningMax) || (fl.warningMin !== undefined && x < fl.warningMin));
                    return <td key={fl.name} className={warn ? 'warn' : ''}>{x !== undefined ? `${x}${fl.unit ? ` ${fl.unit}` : ''}` : '—'}</td>;
                  })}
                </tr>
              );
            })}
          </tbody></table>

          <h4>Alerts up to this time</h4>
          <ul className="alerts">
            {pastAlerts.slice(-8).reverse().map((a) => <li key={a.id} className={`alert ${a.kind}`}><span className="small">{a.message}</span><span className="muted small">{clock(new Date(a.measuredAt).getTime())}</span></li>)}
            {pastAlerts.length === 0 && <li className="muted small">None yet at this time.</li>}
          </ul>

          <h4>Annotations</h4>
          <ul className="notes" data-testid="annotations">
            {notes.map((n) => (
              <li key={n.id} className="small">
                <button className="link" onClick={() => seek(new Date(n.at).getTime())}>{clock(new Date(n.at).getTime())}</button>{n.deviceId && <span className="badge">{n.deviceId}</span>} {n.text}
                {canEdit(ev) && <button className="ghost small-btn" aria-label="Delete annotation" onClick={() => delNote(n.id)}>×</button>}
              </li>
            ))}
            {notes.length === 0 && <li className="muted small">No annotations yet.</li>}
          </ul>
          {canEdit(ev) && <div className="row">
            <input placeholder={`Note at ${clock(t)}${selected ? ` for ${selected}` : ''}`} value={noteText} maxLength={1000} onChange={(e) => setNoteText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') addNote(); }} />
            <button className="small-btn" onClick={addNote} disabled={!noteText.trim()}>Add</button>
          </div>}
        </aside>
      </div>
    </div>
  );
}
