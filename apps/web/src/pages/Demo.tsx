import { useEffect, useMemo, useRef, useState } from 'react';
import { api, fmt, relative } from '../api';
import { MapView } from '../MapView';
import { ExampleCalendar } from './Capacity';
import { Logo } from '../Logo';
import { CSS_THEME, fmtNum, lineChart } from '#shared/charts.ts';
import { gapThresholdMs, positionAt, trailUntil, type Point } from '../playback';

/** Public live demo (ADR 0021): shared, read-only views of synthetic scenarios on the real pipeline. */
function Frame({ children }: { children: React.ReactNode }) {
  return (
    <div className="shell">
      <header className="topbar"><a href="/" className="brand"><Logo size={26} /> Conspectus</a><span className="badge">Live demo · synthetic data</span></header>
      <main className="content">{children}</main>
    </div>
  );
}

export function DemoList() {
  const [d, setD] = useState<any>(null);
  useEffect(() => { const f = () => api.get('/api/demo').then(setD, () => {}); f(); const t = setInterval(f, 5000); return () => clearInterval(t); }, []);
  return (
    <Frame>
      <h1>Live demo</h1>
      <p className="muted">Each demonstration is a real, isolated Conspectus event fed with synthetic telemetry through the same ingestion pipeline researchers use. No sign-up or hardware needed; everything here is read-only and shared by all visitors.</p>
      {d && !d.enabled && <p className="card notice">The live demo is offline at the moment. Please check back later.</p>}
      <div className="demo-grid" data-testid="demo-list">
        {(d?.scenarios ?? []).map((s: any) => (
          <div key={s.id} className="card">
            <h3>{s.title}</h3>
            <p className="small">{s.description}</p>
            <p className="small muted">{s.devices} simulated devices · <span className={`badge ${s.status === 'live' ? 'state-active' : ''}`}>{s.status}</span></p>
            {s.available ? <a className="button" href={`/demo/${s.id}`} data-testid={`open-${s.id}`}>Open demo</a> : <span className="muted small">Not running</span>}
          </div>
        ))}
      </div>
      <section className="card demo-calendar">
        <h2>Booking a slot</h2>
        <p className="small muted">Researchers pick days on an availability calendar when they create an event. This is what it looks like when the platform is busy.</p>
        <ExampleCalendar />
      </section>
    </Frame>
  );
}

export function DemoViewer({ id }: { id: string }) {
  const [meta, setMeta] = useState<any>(null);
  const [state, setState] = useState<any>({ devices: [], alerts: [] });
  const [tracks, setTracks] = useState<any[]>([]);
  const [analytics, setAnalytics] = useState<any>(null);
  const [error, setError] = useState('');
  const [replay, setReplay] = useState<number | null>(null);
  const raf = useRef(0);
  useEffect(() => {
    let m: any = null;
    const f = () => api.get(`/api/demo/${id}`).then((x) => { m = x; setMeta(x); }, (e) => setError(e.status === 404 ? 'This demonstration is not running.' : String(e)));
    f();
    // Poll quickly until the stack is live and set up (geofences exist), then slowly.
    const t = setInterval(() => { if (!m || m.status !== 'live' || m.geofences.length === 0 || Date.now() % 15_000 < 3000) f(); }, 3000);
    return () => clearInterval(t);
  }, [id]);
  useEffect(() => {
    if (!meta) return;
    const s = () => api.get(`/api/demo/${id}/state`).then(setState, () => {});
    const tr = () => api.get(`/api/demo/${id}/tracks?minutes=30`).then((r) => setTracks(r.devices), () => {});
    const an = () => api.get(`/api/demo/${id}/analytics`).then(setAnalytics, () => {});
    s(); tr(); an();
    const t1 = setInterval(s, 3000), t2 = setInterval(tr, 15_000), t3 = setInterval(an, 60_000);
    return () => { clearInterval(t1); clearInterval(t2); clearInterval(t3); };
  }, [meta?.status]);
  const range = useMemo(() => {
    const all = tracks.flatMap((d) => d.points.map((p: Point) => p[0]));
    return all.length ? { from: Math.min(...all), to: Math.max(...all) } : null;
  }, [tracks]);
  function startReplay() {
    if (!range) return;
    cancelAnimationFrame(raf.current);
    const t0 = performance.now();
    const dur = 20_000; // 30 minutes in 20 seconds
    const step = (now: number) => {
      const f = Math.min((now - t0) / dur, 1);
      setReplay(range.from + f * (range.to - range.from));
      if (f < 1) raf.current = requestAnimationFrame(step); else setTimeout(() => setReplay(null), 1500);
    };
    raf.current = requestAnimationFrame(step);
  }
  useEffect(() => () => cancelAnimationFrame(raf.current), []);
  if (error) return <Frame><div className="card"><h2>Not available</h2><p className="muted">{error}</p><a href="/demo">All demonstrations</a></div></Frame>;
  if (!meta) return <Frame><div className="center muted">Loading…</div></Frame>;
  const sc = meta.scenario;
  const gap = gapThresholdMs(5);
  const replayFrame = replay === null ? null : tracks.map((d) => { const pts = d.points as Point[]; const p = positionAt(pts, replay, gap); return { d, p, trail: trailUntil(pts, replay, p) }; });
  const devices = replayFrame
    ? replayFrame.filter((x) => x.p).map((x) => ({ deviceId: x.d.deviceId, online: true, status: x.p!.status, position: { lat: x.p!.lat, lon: x.p!.lon, source: 'telemetry' } }))
    : state.devices;
  const trails = (replayFrame ? replayFrame.map((x) => ({ deviceId: x.d.deviceId, coords: x.trail })) : tracks.map((d) => ({ deviceId: d.deviceId, coords: (d.points as Point[]).map((p) => [p[2], p[1]] as [number, number]) })));
  const fields = sc.fields.filter((f: any) => f.type === 'number').slice(0, 3);
  const firstField = fields[0]?.name;
  return (
    <Frame>
      <p className="small"><a href="/demo">← All demonstrations</a></p>
      <h1>{sc.title}</h1>
      <p className="muted">{sc.description}</p>
      <div className={replay === null ? 'demo-banner' : 'playback-banner'} data-testid="demo-banner">
        {replay === null ? <>Live · synthetic data through the real Conspectus pipeline{meta.status !== 'live' && ' · starting up, this takes about a minute'}</> : <>Replay · recorded positions at {new Date(replay).toLocaleTimeString()}</>}
        <button className="small-btn right" onClick={startReplay} disabled={!range || replay !== null} data-testid="demo-replay">Replay last 30 minutes</button>
      </div>
      <div className="tiles" data-testid="demo-tiles">
        <div><strong>{state.counts?.accepted?.toLocaleString() ?? '—'}</strong><span>messages ingested</span></div>
        <div><strong>{state.devices.filter((d: any) => d.online).length}/{state.devices.length}</strong><span>devices online</span></div>
        <div><strong>{state.counts?.alerts ?? 0}</strong><span>alerts</span></div>
        <div><strong>{meta.geofences.length}</strong><span>geofences</span></div>
        <div><strong>{analytics?.result ? `${fmtNum((analytics.result.devices.reduce((a: number, d: any) => a + (d.availability ?? 0), 0) / Math.max(analytics.result.devices.length, 1)) * 100, 1)} %` : '—'}</strong><span>mean availability</span></div>
      </div>
      <div className="cop">
        <div className="map-wrap"><MapView variant={replay === null ? 'live' : 'playback'} center={sc.center} devices={devices} trails={trails} geofences={meta.geofences} selected={null} onSelect={() => {}} drawing={false} draft={[]} onDraftPoint={() => {}} popup fieldInfo={Object.fromEntries(sc.fields.map((f: any) => [f.name, f]))} /></div>
        <aside className="side">
          <h4>Devices</h4>
          <table className="kv data-table small" data-testid="demo-devices"><thead><tr><th>Device</th><th>Seen</th>{fields.map((f: any) => <th key={f.name}>{f.label ?? f.name}</th>)}</tr></thead>
            <tbody>{state.devices.map((d: any) => <tr key={d.deviceId}><th>{d.name || d.deviceId}</th><td>{relative(d.lastMeasuredAt)}</td>{fields.map((f: any) => {
              const v = d.values?.[f.name];
              const warn = typeof v === 'number' && ((f.warningMax !== undefined && v > f.warningMax) || (f.warningMin !== undefined && v < f.warningMin));
              return <td key={f.name} className={warn ? 'warn' : ''}>{v ?? '—'}{v !== undefined && f.unit ? ` ${f.unit}` : ''}</td>;
            })}</tr>)}</tbody></table>
          <h4>Alerts</h4>
          <ul className="alerts" data-testid="demo-alerts">{state.alerts.slice(0, 8).map((a: any, i: number) => <li key={i} className={`alert ${a.kind}`}><span className="small">{a.message}</span><span className="muted small">{fmt(a.measuredAt)}</span></li>)}
            {state.alerts.length === 0 && <li className="muted small">No alerts yet.</li>}</ul>
          {analytics?.result && firstField && analytics.result.fields[firstField] && (
            <><h4>Analytics: {fields[0].label ?? firstField} trend</h4>
              <div className="chart" dangerouslySetInnerHTML={{ __html: lineChart({ theme: CSS_THEME, label: `${firstField} trend`, unit: fields[0].unit, height: 140, points: analytics.result.fields[firstField].trend.map((p: any) => ({ t: new Date(p.t).getTime(), v: p.mean, n: p.n })) }) }} />
              <p className="muted small">Computed by the event's own worker at {fmt(analytics.finishedAt)} (refreshed every 10 minutes).</p></>
          )}
          <p className="small"><a href="/login">Run your own event →</a></p>
        </aside>
      </div>
    </Frame>
  );
}
