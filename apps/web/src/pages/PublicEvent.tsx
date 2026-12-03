import { useEffect, useState } from 'react';
import { api, errorText, fmt, relative } from '../api';
import { MapView } from '../MapView';
import { Logo } from '../Logo';

/** Public read-only event page (ADR 0018): no login; shows only what the owner disclosed. */
export function PublicEvent({ slug }: { slug: string }) {
  const [meta, setMeta] = useState<any>(null);
  const [state, setState] = useState<any>({ devices: [], alerts: [] });
  const [error, setError] = useState('');
  useEffect(() => { api.get(`/api/public/events/${slug}`).then(setMeta, (e) => setError(e.status === 404 ? 'This event is not public or does not exist.' : errorText(e))); }, [slug]);
  useEffect(() => {
    if (!meta) return;
    const f = () => api.get(`/api/public/events/${slug}/state`).then(setState, () => {});
    f(); const t = setInterval(f, 5000); return () => clearInterval(t);
  }, [meta]);
  if (error) return <div className="center"><div className="card"><h2>Not available</h2><p className="muted">{error}</p><a href="/">Conspectus</a></div></div>;
  if (!meta) return <div className="center muted">Loading…</div>;
  const ev = meta.event;
  return (
    <div className="shell public">
      <header className="topbar"><a href="/" className="brand"><Logo size={26} /> Conspectus</a><span className="badge" data-testid="public-badge">Public read-only view</span></header>
      <main className="content">
        <h1>{ev.name}</h1>
        {ev.description && <p className="muted">{ev.description}</p>}
        <p className="small muted">{fmt(ev.startsAt, ev.timezone)} – {fmt(ev.endsAt, ev.timezone)} ({ev.timezone}) · {ev.state}</p>
        <div className="cop">
          <div className="map-wrap"><MapView center={ev.mapCenter} devices={state.devices.map((d: any) => ({ ...d, position: d.position ? { ...d.position, source: 'telemetry' } : null }))} geofences={[]} selected={null} onSelect={() => {}} drawing={false} draft={[]} onDraftPoint={() => {}} popup fieldInfo={Object.fromEntries(meta.shows.fields.map((f: any) => [f.name, f]))} /></div>
          <aside className="side">
            <h4>Devices</h4>
            <table className="kv data-table small" data-testid="public-devices"><thead><tr><th>Device</th><th>Last seen</th>{meta.shows.fields.map((f: any) => <th key={f.name}>{f.label}</th>)}</tr></thead>
              <tbody>{state.devices.map((d: any) => <tr key={d.deviceId}><th>{d.name || d.deviceId}</th><td>{relative(d.lastMeasuredAt)}</td>{meta.shows.fields.map((f: any) => <td key={f.name}>{d.values[f.name] !== undefined ? `${d.values[f.name]}${f.unit ? ` ${f.unit}` : ''}` : '—'}</td>)}</tr>)}</tbody></table>
            {meta.shows.alerts && <><h4>Alerts</h4><ul className="alerts">{state.alerts.map((a: any, i: number) => <li key={i} className={`alert ${a.kind}`}><span className="small">{a.message}</span><span className="muted small">{fmt(a.measuredAt, ev.timezone)}</span></li>)}{state.alerts.length === 0 && <li className="muted small">None.</li>}</ul></>}
            <div className="card notice small" data-testid="public-disclosure"><strong>What this page shows</strong><ul className="methods">{meta.disclosure.map((d: string) => <li key={d}>{d}</li>)}</ul></div>
            <p className="small"><a href={`/app/e/${ev.slug}`}>Team member? Open the full dashboard</a></p>
          </aside>
        </div>
      </main>
    </div>
  );
}
