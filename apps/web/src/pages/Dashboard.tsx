import { useEffect, useState } from 'react';
import { api, errorText, fmt, navigate, relative } from '../api';

export function StateBadge({ state }: { state: string }) {
  return <span className={`badge state-${state}`}>{state.replace('_', '-')}</span>;
}

const toLocalInput = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

export function Dashboard() {
  const [events, setEvents] = useState<any[] | null>(null);
  const [max, setMax] = useState(2);
  const [limits, setLimits] = useState<any>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const tomorrow = new Date(Date.now() + 86400_000);
  const [form, setForm] = useState({
    name: '', slug: '', description: '', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    startsAt: toLocalInput(tomorrow), endsAt: toLocalInput(new Date(tomorrow.getTime() + 2 * 86400_000)),
    preflightDays: 1, expectedDevices: 10, expectedIntervalSeconds: 5, lat: '10.3105', lon: '123.9784', zoom: '13', templateId: '',
  });
  const [templates, setTemplates] = useState<any[]>([]);
  const loadTemplates = () => api.get('/api/templates').then((r) => setTemplates(r.templates), () => {});
  useEffect(() => { loadTemplates(); }, []);
  /** Choosing a template prefills map view, time zone, preflight and device count (ADR 0023). */
  function pickTemplate(id: string) {
    set('templateId', id);
    const t = templates.find((x) => x.id === id);
    if (!t) return;
    const c = t.contents;
    setForm((f) => ({ ...f, templateId: id,
      ...(c.mapCenter ? { lat: String(c.mapCenter.lat), lon: String(c.mapCenter.lon), zoom: String(c.mapCenter.zoom) } : {}),
      ...(c.timezone ? { timezone: c.timezone } : {}), ...(c.preflightDays !== null ? { preflightDays: c.preflightDays } : {}),
      ...(c.expectedDevices ? { expectedDevices: c.expectedDevices } : {}) }));
  }
  async function delTemplate(id: string) { try { await api.del(`/api/templates/${id}`); loadTemplates(); } catch (e) { setError(errorText(e)); } }
  const set = (k: string, v: string | number) => setForm((f) => ({ ...f, [k]: v }));

  const load = () => api.get('/api/events').then((r) => { setEvents(r.events); setMax(r.capacity.maxConcurrentEvents); setLimits(r.limits ?? null); }, (e) => setError(errorText(e)));
  useEffect(() => { load(); const t = setInterval(load, 5000); return () => clearInterval(t); }, []);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const r = await api.post('/api/events', {
        name: form.name, slug: form.slug, description: form.description, timezone: form.timezone,
        startsAt: new Date(form.startsAt).toISOString(), endsAt: new Date(form.endsAt).toISOString(),
        preflightDays: Number(form.preflightDays), expectedDevices: Number(form.expectedDevices), expectedIntervalSeconds: Number(form.expectedIntervalSeconds),
        mapCenter: { lat: Number(form.lat), lon: Number(form.lon), zoom: Number(form.zoom) },
        ...(form.templateId ? { templateId: form.templateId } : {}),
      });
      navigate(`/app/events/${r.event.id}`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid-2">
      <section>
        <h2>Your research events</h2>
        {events === null ? <p className="muted">Loading…</p> : events.length === 0 ? <p className="muted">No events yet. Schedule your first one.</p> : (
          <div className="list">
            {events.map((e) => (
              <a key={e.id} className="card row-card" href={`/app/events/${e.id}`} onClick={(x) => { x.preventDefault(); navigate(`/app/events/${e.id}`); }}>
                <div><strong>{e.name}</strong><div className="muted small">{e.slug} · {fmt(e.startsAt, e.timezone)} → {fmt(e.endsAt, e.timezone)}</div></div>
                <div className="right"><StateBadge state={e.state} /><div className="muted small">{e.state === 'destroyed' ? `destroyed ${relative(e.destroyedAt)}` : `expires ${relative(e.expiresAt)}`}</div></div>
              </a>
            ))}
          </div>
        )}
      </section>
      <section>
        <form className="card form" onSubmit={create}>
          <h2>Schedule an event</h2>
          <p className="muted small">Capacity: up to {max} overlapping events platform-wide. The environment is provisioned when preflight begins and destroyed 48 h after the event ends.</p>
          {limits && <p className="small beta-limits" data-testid="beta-limits">Free beta: up to {limits.maxDevicesPerEvent} devices, {limits.maxPreflightDays} days of preflight, {limits.maxLiveHours / 24} days live and {limits.maxPostEventHours} h post-event per event; {limits.eventsPerAccount} provisioned event per account at a time. Longer studies and more devices: coming soon.</p>}
          <label>Start from a template<select value={form.templateId} onChange={(e) => pickTemplate(e.target.value)} data-testid="template-select">
            <option value="">Blank event</option>
            <optgroup label="Starter templates">{templates.filter((t) => t.builtIn).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</optgroup>
            {templates.some((t) => !t.builtIn) && <optgroup label="Your templates">{templates.filter((t) => !t.builtIn).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</optgroup>}
          </select></label>
          {form.templateId && (() => { const t = templates.find((x) => x.id === form.templateId); return t ? <p className="muted small" data-testid="template-summary">{t.description || `${t.contents.fields} fields, ${t.contents.groups} groups, ${t.contents.geofences} geofences, ${t.contents.rules} rules`}. Applied automatically when the event's environment is ready.</p> : null; })()}
          <label>Name<input required value={form.name} onChange={(e) => set('name', e.target.value)} placeholder="Coastal drone survey" /></label>
          <label>URL slug<input required value={form.slug} onChange={(e) => set('slug', e.target.value.toLowerCase())} placeholder="coastal-survey" pattern="[a-z0-9][a-z0-9-]{1,38}[a-z0-9]" /></label>
          <label>Description<textarea value={form.description} onChange={(e) => set('description', e.target.value)} rows={2} /></label>
          <div className="row">
            <label>Starts<input type="datetime-local" required value={form.startsAt} onChange={(e) => set('startsAt', e.target.value)} /></label>
            <label>Ends<input type="datetime-local" required value={form.endsAt} onChange={(e) => set('endsAt', e.target.value)} /></label>
          </div>
          <div className="row">
            <label>Timezone<input value={form.timezone} onChange={(e) => set('timezone', e.target.value)} /></label>
            <label>Preflight days<input type="number" min={0} max={7} value={form.preflightDays} onChange={(e) => set('preflightDays', e.target.value)} /></label>
            <label>Devices<input type="number" min={1} max={limits?.maxDevicesPerEvent ?? 100} value={form.expectedDevices} onChange={(e) => set('expectedDevices', e.target.value)} /></label>
            <label>Report every (s)<input type="number" min={1} max={86400} value={form.expectedIntervalSeconds} onChange={(e) => set('expectedIntervalSeconds', e.target.value)} /></label>
          </div>
          <div className="row">
            <label>Map lat<input value={form.lat} onChange={(e) => set('lat', e.target.value)} /></label>
            <label>Map lon<input value={form.lon} onChange={(e) => set('lon', e.target.value)} /></label>
            <label>Zoom<input value={form.zoom} onChange={(e) => set('zoom', e.target.value)} /></label>
          </div>
          {error && <p className="error">{error}</p>}
          <button disabled={busy}>{busy ? 'Scheduling…' : 'Schedule event'}</button>
        </form>
        {templates.some((t) => !t.builtIn) && (
          <div className="card" data-testid="my-templates">
            <h3>Your templates</h3>
            <ul className="recent small">{templates.filter((t) => !t.builtIn).map((t) => (
              <li key={t.id} className="report-row"><strong>{t.name}</strong><span className="muted">{t.contents.fields} fields · {t.contents.groups} groups · {t.contents.geofences} geofences · {t.contents.rules} rules</span>
                <button className="ghost small-btn right" onClick={() => delTemplate(t.id)}>Delete</button></li>
            ))}</ul>
          </div>
        )}
      </section>
    </div>
  );
}
