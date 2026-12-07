import { useEffect, useState } from 'react';
import { CapacityCalendar } from './Capacity';
import { api, errorText, fmt, relative } from '../api';
import { CSS_THEME, fmtNum, hbars, lineChart } from '#shared/charts.ts';

/**
 * Platform administration (ADR 0019): operational metadata and predefined, audited operations.
 * No research payloads are shown or reachable from here.
 */
const bytes = (n: number | null | undefined) => (n === null || n === undefined ? '—' : n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.round(n / 1e3)} kB`);
const Svg = ({ svg }: { svg: string }) => <div className="chart" dangerouslySetInnerHTML={{ __html: svg }} />;
const SECTIONS = ['Overview', 'Events', 'Reservations', 'Resources', 'Accounts', 'Feedback', 'Settings', 'Audit log'] as const;

export function AdminPage() {
  const [tab, setTab] = useState<(typeof SECTIONS)[number]>('Overview');
  const [o, setO] = useState<any>(null);
  const [msg, setMsg] = useState('');
  const load = () => api.get('/api/admin/overview').then(setO, (e) => setMsg(errorText(e)));
  useEffect(() => { load(); const t = setInterval(load, 10_000); return () => clearInterval(t); }, []);
  if (msg && !o) return <div className="card"><h2>Not available</h2><p className="muted">{msg}</p></div>;
  if (!o) return <div className="center muted">Loading…</div>;
  return (
    <div className="admin">
      <h1>Platform administration</h1>
      <p className="muted small">Operational view only: research telemetry, payloads and credentials are not accessible here. Every action is recorded in the audit log.</p>
      {o.settings.maintenance.enabled && <p className="card notice small">Maintenance mode is on: {o.settings.maintenance.message || 'no message'}</p>}
      <div className="tabs">{SECTIONS.map((s) => <button key={s} className={s === tab ? 'tab active' : 'tab'} onClick={() => setTab(s)}>{s}</button>)}</div>
      {msg && <p className="error small">{msg}</p>}
      {tab === 'Overview' && <Overview o={o} />}
      {tab === 'Events' && <Events o={o} reload={load} setMsg={setMsg} />}
      {tab === 'Reservations' && <Reservations />}
      {tab === 'Resources' && <Resources />}
      {tab === 'Accounts' && <Accounts setMsg={setMsg} />}
      {tab === 'Feedback' && <FeedbackAdmin setMsg={setMsg} />}
      {tab === 'Settings' && <Settings o={o} reload={load} setMsg={setMsg} />}
      {tab === 'Audit log' && <Audit />}
    </div>
  );
}

function Overview({ o }: { o: any }) {
  const total = o.ingestion.perMinute.reduce((a: number, m: any) => a + m.accepted, 0);
  const health = Object.entries(o.health).filter(([k]) => k !== 'lastOrchestratorAction') as [string, any][];
  return (
    <>
      <div className="tiles" data-testid="admin-tiles">
        <div><strong>{(o.byState.active ?? 0) + (o.byState.preflight ?? 0)}</strong><span>live events (preflight + active)</span></div>
        <div><strong>{o.byState.scheduled ?? 0}</strong><span>scheduled</span></div>
        <div><strong>{(o.byState.post_event ?? 0) + (o.byState.destroying ?? 0)}</strong><span>awaiting or in destruction</span></div>
        <div><strong className={o.byState.failed ? 'error' : ''}>{o.byState.failed ?? 0}</strong><span>failed environments</span></div>
        <div><strong>{o.capacity.inUseNow}/{o.capacity.max}</strong><span>capacity in use now</span></div>
        <div><strong>{o.devices.reportingLast5Min}/{o.devices.registered}</strong><span>devices reporting (5 min)</span></div>
        <div><strong>{o.devices.connected.mqtt + o.devices.connected.websocket}</strong><span>persistent device connections</span></div>
        <div><strong>{o.queue.telemetryBacklog}</strong><span>telemetry backlog</span></div>
        <div><strong>{o.queue.jobs}</strong><span>queued jobs</span></div>
        <div><strong>{bytes(o.storage.eventDbBytes + o.storage.controlDbBytes)}</strong><span>database storage</span></div>
        <div><strong>{o.feedback?.new ?? 0}</strong><span>new feedback</span></div>
      </div>
      <div className="grid-2">
        <div className="card"><h3>Ingestion (last hour)</h3><p className="small muted">{total.toLocaleString()} accepted messages · per minute</p>
          <Svg svg={lineChart({ theme: CSS_THEME, label: 'Accepted messages per minute', zeroBased: true, height: 160, points: o.ingestion.perMinute.map((m: any) => ({ t: new Date(m.t).getTime(), v: m.accepted })) })} /></div>
        <div className="card"><h3>Platform health</h3>
          <table className="kv small" data-testid="admin-health"><tbody>{health.map(([k, v]) => <tr key={k}><th>{k}</th><td className={v.ok ? '' : 'error'}>{v.ok ? `ok (${v.ms} ms)` : `down: ${v.error}`}</td></tr>)}
            <tr><th>last orchestrator action</th><td>{relative(o.health.lastOrchestratorAction)}</td></tr></tbody></table>
          <h3>Recent deletions</h3>
          <ul className="recent small">{o.deletions.map((d: any) => <li key={d.eventId}>{d.slug} · {d.trigger} · {d.verifiedSteps} verified steps · {fmt(d.issuedAt)}</li>)}{o.deletions.length === 0 && <li className="muted">None.</li>}</ul>
        </div>
      </div>
    </>
  );
}

function Events({ o, reload, setMsg }: { o: any; reload: () => void; setMsg: (s: string) => void }) {
  const act = async (id: string, what: string, body?: object) => {
    try { await api.post(`/api/admin/events/${id}/${what}`, body); setMsg(`${what} requested.`); reload(); } catch (e) { setMsg(errorText(e)); }
  };
  return (
    <div className="card table-scroll">
      <table className="kv data-table small" data-testid="admin-events"><thead><tr><th>Event</th><th>Owner</th><th>State</th><th>Window</th><th>Devices</th><th>Backlog</th><th>DB</th><th>Last error</th><th /></tr></thead>
        <tbody>{o.events.map((e: any) => (
          <tr key={e.id}>
            <th>{e.slug}<div className="muted">{e.name}{e.visibility === 'public' ? ' · public' : ''}</div></th><td>{e.owner}{e.members ? ` +${e.members}` : ''}</td>
            <td><span className={`badge state-${e.state}`}>{e.state}</span></td><td>{fmt(e.provisionAt)} → {fmt(e.expiresAt)}</td>
            <td>{e.live ? `${e.live.reporting}/${e.live.devices}` : '—'}</td><td>{e.live?.backlog ?? '—'}</td><td>{e.live ? bytes(e.live.db_bytes) : '—'}</td>
            <td className="error">{e.lastError ?? ''}</td>
            <td className="nowrap">
              {e.state === 'failed' && <button className="ghost small-btn" onClick={() => act(e.id, 'retry-provisioning')}>Retry provisioning</button>}
              {e.state === 'destroying' && <button className="ghost small-btn" onClick={() => act(e.id, 'retry-destruction')}>Retry destruction</button>}
              {!['destroying', 'destroyed'].includes(e.state) && <button className="ghost small-btn" onClick={() => { const reason = prompt(`Reason for removing "${e.slug}" (sent to the owner):`); if (reason) act(e.id, 'destroy', { reason }); }}>Remove…</button>}
            </td>
          </tr>
        ))}</tbody></table>
    </div>
  );
}

/** Reservations, capacity calendar and waiting list (S25). */
function Reservations() {
  const [r, setR] = useState<any>(null);
  const [cal, setCal] = useState<any>(null);
  useEffect(() => { api.get('/api/admin/reservations').then(setR, () => {}); api.get('/api/capacity/calendar?days=45').then(setCal, () => {}); }, []);
  if (!r) return <p className="muted">Loading…</p>;
  return (
    <div data-testid="admin-reservations">
      {cal && <div className="card"><h3>Capacity calendar</h3><CapacityCalendar cal={cal} /></div>}
      <div className="card table-scroll"><h3>Reservations</h3>
        <table className="kv data-table small"><thead><tr><th>Event</th><th>Owner</th><th>State</th><th>Environment</th><th>Live</th><th>Devices</th><th>Reserved / 10 s</th></tr></thead>
          <tbody>{r.reservations.map((e: any) => <tr key={e.id}><td>{e.name} <span className="muted">{e.slug}</span></td><td>{e.owner}</td><td>{e.state}</td><td>{fmt(e.provisionAt)} → {fmt(e.expiresAt)}</td><td>{fmt(e.startsAt)} → {fmt(e.endsAt)}</td><td>{e.expectedDevices}</td><td className="tabular">{e.reservedPer10s}</td></tr>)}
            {r.reservations.length === 0 && <tr><td colSpan={7} className="muted">None.</td></tr>}</tbody></table>
        <p className="muted small">Operators can remove a reservation (with a reason sent to the owner) from the Events section.</p></div>
      <div className="card"><h3>Waiting list</h3>
        <ul className="recent small">{r.waitlist.map((w: any) => <li key={w.id}>{w.owner}: {fmt(w.startsAt)} → {fmt(w.endsAt)} · {w.status}{w.offerExpiresAt ? ` (offer until ${fmt(w.offerExpiresAt)})` : ''}</li>)}
          {r.waitlist.length === 0 && <li className="muted">Empty.</li>}</ul></div>
    </div>
  );
}

function Resources() {
  const [r, setR] = useState<any>(null);
  const [err, setErr] = useState('');
  useEffect(() => { const f = () => api.get('/api/admin/resources').then(setR, (e) => setErr(errorText(e))); f(); const t = setInterval(f, 10_000); return () => clearInterval(t); }, []);
  if (err) return <p className="error small">{err}</p>;
  if (!r) return <p className="muted">Collecting…</p>;
  const disk = r.host.disk;
  return (
    <>
      <div className="tiles" data-testid="admin-resources">
        <div><strong>{fmtNum(r.totals.cpuPercent, 1)} %</strong><span>CPU (of {r.host.cpus} cores × 100 %)</span></div>
        <div><strong>{bytes(r.totals.memBytes)}</strong><span>memory of {bytes(r.host.memTotalBytes)}</span></div>
        <div><strong>{disk ? `${(((disk.totalBytes - disk.freeBytes) / disk.totalBytes) * 100).toFixed(0)} %` : '—'}</strong><span>disk used {disk ? `(${bytes(disk.freeBytes)} free)` : ''}</span></div>
        <div><strong>{r.totals.netRxRate === null ? '—' : `${bytes(r.totals.netRxRate)}/s`}</strong><span>network in</span></div>
        <div><strong>{r.totals.netTxRate === null ? '—' : `${bytes(r.totals.netTxRate)}/s`}</strong><span>network out</span></div>
      </div>
      <div className="grid-2">
        <div className="card"><h3>Memory by container</h3><Svg svg={hbars({ theme: CSS_THEME, label: 'Memory by container', items: r.containers.map((c: any) => ({ label: c.eventSlug ? `${c.eventSlug}/${c.component}` : c.component, value: c.memBytes, display: bytes(c.memBytes) })) })} /></div>
        <div className="card table-scroll"><h3>Containers</h3><table className="kv data-table small"><thead><tr><th>Container</th><th>CPU</th><th>Memory</th><th>Limit</th><th>Net in/out</th></tr></thead>
          <tbody>{r.containers.map((c: any) => <tr key={c.name}><th>{c.name}</th><td>{fmtNum(c.cpuPercent, 1)} %</td><td>{bytes(c.memBytes)}</td><td>{bytes(c.memLimit)}</td><td>{bytes(c.netRxBytes)} / {bytes(c.netTxBytes)}</td></tr>)}</tbody></table>
          <h3>Volumes</h3>{r.storage ? <ul className="recent small">{r.storage.volumes.map((v: any) => <li key={v.name}>{v.name}{v.eventSlug ? ` (${v.eventSlug})` : ''}: {bytes(v.bytes)}</li>)}</ul> : <p className="muted small">Measuring volume sizes…</p>}</div>
      </div>
      <p className="muted small">Collected {fmt(r.collectedAt)} by the orchestrator's read-only statistics endpoint (Docker {r.host.dockerVersion}). Only Conspectus resources are listed.</p>
    </>
  );
}

function Accounts({ setMsg }: { setMsg: (s: string) => void }) {
  const [q, setQ] = useState('');
  const [users, setUsers] = useState<any[]>([]);
  const load = () => api.get(`/api/admin/users?q=${encodeURIComponent(q)}`).then((r) => setUsers(r.users), (e) => setMsg(errorText(e)));
  useEffect(() => { load(); }, [q]);
  const suspend = async (u: any) => { const reason = prompt(`Reason for suspending ${u.email}:`); if (!reason) return; try { await api.post(`/api/admin/users/${u.id}/suspend`, { reason }); load(); } catch (e) { setMsg(errorText(e)); } };
  const unsuspend = async (u: any) => { try { await api.post(`/api/admin/users/${u.id}/unsuspend`); load(); } catch (e) { setMsg(errorText(e)); } };
  return (
    <div className="card table-scroll">
      <input placeholder="Search email" value={q} onChange={(e) => setQ(e.target.value)} />
      <table className="kv data-table small" data-testid="admin-users"><thead><tr><th>Email</th><th>Joined</th><th>Last sign-in</th><th>Events</th><th>Status</th><th /></tr></thead>
        <tbody>{users.map((u) => <tr key={u.id}><th>{u.email}{u.platformAdmin && <span className="badge">admin</span>}</th><td>{fmt(u.createdAt)}</td><td>{relative(u.lastLoginAt)}</td><td>{u.events}</td>
          <td>{u.suspendedAt ? <span className="error">suspended: {u.suspendedReason}</span> : 'active'}</td>
          <td>{!u.platformAdmin && (u.suspendedAt ? <button className="ghost small-btn" onClick={() => unsuspend(u)}>Unsuspend</button> : <button className="ghost small-btn" onClick={() => suspend(u)}>Suspend…</button>)}</td></tr>)}</tbody></table>
    </div>
  );
}

function Settings({ o, reload, setMsg }: { o: any; reload: () => void; setMsg: (s: string) => void }) {
  const [s, setS] = useState<any>(o.settings);
  const save = async () => { try { await api.put('/api/admin/settings', { ...s, maxConcurrentEvents: s.maxConcurrentEvents === '' ? null : s.maxConcurrentEvents }); setMsg('Settings saved.'); reload(); } catch (e) { setMsg(errorText(e)); } };
  return (
    <div className="card form" data-testid="admin-settings">
      <label className="check"><input type="checkbox" checked={s.registrationsPaused} onChange={(e) => setS({ ...s, registrationsPaused: e.target.checked })} /> Pause new registrations (invited collaborators can still join)</label>
      <label className="check"><input type="checkbox" checked={s.eventCreationPaused} onChange={(e) => setS({ ...s, eventCreationPaused: e.target.checked })} /> Pause new event creation</label>
      <label className="check"><input type="checkbox" checked={s.maintenance.enabled} onChange={(e) => setS({ ...s, maintenance: { ...s.maintenance, enabled: e.target.checked } })} /> Maintenance mode (researcher dashboards paused; device ingestion continues)</label>
      <label>Maintenance message<input value={s.maintenance.message} maxLength={300} onChange={(e) => setS({ ...s, maintenance: { ...s.maintenance, message: e.target.value } })} /></label>
      <label>Global capacity: concurrent events (empty = configuration default {o.maxConcurrentEvents})<input type="number" min={0} max={100} value={s.maxConcurrentEvents ?? ''} onChange={(e) => setS({ ...s, maxConcurrentEvents: e.target.value === '' ? null : Number(e.target.value) })} /></label>
      <label>Status page notice level<select value={s.statusNotice?.level ?? ''} onChange={(e) => setS({ ...s, statusNotice: e.target.value ? { level: e.target.value, message: s.statusNotice?.message ?? '' } : null })}>
        <option value="">No notice</option><option value="info">Information</option><option value="degraded">Degraded service</option><option value="outage">Outage</option></select></label>
      {s.statusNotice && <label>Status page notice<input value={s.statusNotice.message} maxLength={500} onChange={(e) => setS({ ...s, statusNotice: { ...s.statusNotice, message: e.target.value } })} /></label>}
      <label className="check"><input type="checkbox" checked={s.demo?.enabled ?? false} onChange={(e) => setS({ ...s, demo: { ...(s.demo ?? { scenarios: ['drones'] }), enabled: e.target.checked } })} /> Public live demo (each scenario runs one small isolated event stack)</label>
      <div className="row wrap small">{['drones', 'environment', 'robots', 'search-rescue'].map((id) => (
        <label key={id} className="check"><input type="checkbox" checked={(s.demo?.scenarios ?? []).includes(id)} onChange={(e) => setS({ ...s, demo: { enabled: s.demo?.enabled ?? false, scenarios: e.target.checked ? [...(s.demo?.scenarios ?? []), id] : (s.demo?.scenarios ?? []).filter((x: string) => x !== id) } })} /> {id}</label>
      ))}</div>
      <label className="check" data-testid="admin-app-review"><input type="checkbox" checked={s.appReview ?? false} disabled={!o.appReviewEmail && !s.appReview} onChange={(e) => setS({ ...s, appReview: e.target.checked })} /> App Store review access {o.appReviewEmail ? <>(<span className="mono">{o.appReviewEmail}</span> signs in with its fixed code and watches a private review event; switch off after approval)</> : '(not configured: set APP_REVIEW_EMAIL and APP_REVIEW_CODE on the server)'}</label>
      <label>Event quota per owner (0 = unlimited)<input type="number" min={0} max={1000} value={s.eventsPerOwner} onChange={(e) => setS({ ...s, eventsPerOwner: Number(e.target.value) })} /></label>
      <button onClick={save} data-testid="admin-save">Save settings</button>
    </div>
  );
}

function Audit() {
  const [entries, setEntries] = useState<any[]>([]);
  const [filter, setFilter] = useState('');
  useEffect(() => { api.get(`/api/admin/audit?limit=300${filter ? `&action=${encodeURIComponent(filter)}` : ''}`).then((r) => setEntries(r.entries), () => {}); }, [filter]);
  return (
    <div className="card table-scroll">
      <select value={filter} onChange={(e) => setFilter(e.target.value)}><option value="">All actions</option><option value="admin.">Administrator actions</option><option value="event.">Event lifecycle</option><option value="member.">Team changes</option></select>
      <table className="kv data-table small" data-testid="admin-audit"><thead><tr><th>Time</th><th>Actor</th><th>Action</th><th>Event</th><th>Detail</th></tr></thead>
        <tbody>{entries.map((a, i) => <tr key={i}><td>{fmt(a.at)}</td><td>{a.actor}</td><td><code>{a.action}</code></td><td>{a.slug ?? ''}</td><td className="small">{JSON.stringify(a.detail).slice(0, 160)}</td></tr>)}</tbody></table>
    </div>
  );
}

function FeedbackAdmin({ setMsg }: { setMsg: (s: string) => void }) {
  const [data, setData] = useState<any>(null);
  const [status, setStatus] = useState('');
  const load = () => api.get(`/api/admin/feedback${status ? `?status=${status}` : ''}`).then(setData, (e) => setMsg(errorText(e)));
  useEffect(() => { load(); }, [status]);
  const update = async (id: number, patch: object) => { try { await api.patch(`/api/admin/feedback/${id}`, patch); load(); } catch (e) { setMsg(errorText(e)); } };
  if (!data) return <p className="muted">Loading…</p>;
  return (
    <div className="card">
      <div className="row"><span className="small">{data.counts.new} new of {data.counts.total}</span>
        <select value={status} onChange={(e) => setStatus(e.target.value)} className="right"><option value="">All</option>{['new', 'triaged', 'planned', 'resolved', 'wontfix'].map((x) => <option key={x}>{x}</option>)}</select></div>
      <ul className="recent" data-testid="admin-feedback">{data.feedback.map((f: any) => (
        <li key={f.id} className="small feedback-item">
          <div><span className="badge">{f.kind}</span> <strong>#{f.id}</strong> {f.email} · {fmt(f.createdAt)}{f.page && <> · <code>{f.page}</code></>}</div>
          <p>{f.message}</p>
          {f.diagnostics && <details><summary>Diagnostics (consented)</summary><pre tabIndex={0} role="region" aria-label="Diagnostics">{JSON.stringify(f.diagnostics, null, 2)}</pre></details>}
          <div className="row">
            <select value={f.status} onChange={(e) => update(f.id, { status: e.target.value })} aria-label="Status">{['new', 'triaged', 'planned', 'resolved', 'wontfix'].map((x) => <option key={x}>{x}</option>)}</select>
            <input placeholder="Category" defaultValue={f.category ?? ''} onBlur={(e) => e.target.value !== (f.category ?? '') && update(f.id, { category: e.target.value || null })} />
            <input placeholder="Operator note" defaultValue={f.operatorNote ?? ''} onBlur={(e) => e.target.value !== (f.operatorNote ?? '') && update(f.id, { note: e.target.value || null })} />
          </div>
        </li>
      ))}{data.feedback.length === 0 && <li className="muted">No feedback.</li>}</ul>
    </div>
  );
}
