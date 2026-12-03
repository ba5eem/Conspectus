import { useEffect, useState } from 'react';
import { api, errorText, fmt, navigate, relative } from '../api';
import { CreateWizard } from './Wizard';
import { CapacityPanel } from './Capacity';

export function StateBadge({ state }: { state: string }) {
  return <span className={`badge state-${state}`}>{state.replace('_', '-')}</span>;
}


export function Dashboard() {
  const [events, setEvents] = useState<any[] | null>(null);
  const [max, setMax] = useState(2);
  const [limits, setLimits] = useState<any>(null);
  const [error, setError] = useState('');
  const [templates, setTemplates] = useState<any[]>([]);
  const [picked, setPicked] = useState<{ date: string; at: number } | null>(null);
  const pickDay = (date: string) => { setPicked({ date, at: Date.now() }); document.querySelector('[data-testid=create-wizard]')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
  const loadTemplates = () => api.get('/api/templates').then((r) => setTemplates(r.templates), () => {});
  useEffect(() => { loadTemplates(); }, []);
  async function delTemplate(id: string) { try { await api.del(`/api/templates/${id}`); loadTemplates(); } catch (e) { setError(errorText(e)); } }

  const load = () => api.get('/api/events').then((r) => { setEvents(r.events); setMax(r.capacity.maxConcurrentEvents); setLimits(r.limits ?? null); }, (e) => setError(errorText(e)));
  useEffect(() => { load(); const t = setInterval(load, 5000); return () => clearInterval(t); }, []);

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
        <CapacityPanel onPick={pickDay} />
      </section>
      <section>
        <CreateWizard templates={templates} limits={limits} onCreated={load} pickedDate={picked} />
        {limits && <p className="small beta-limits" data-testid="beta-limits">Free beta: up to {limits.maxDevicesPerEvent} devices reporting at most every {limits.minReportIntervalSeconds} s, {limits.maxPreflightDays} days of preflight, {limits.maxLiveHours / 24} days live and {limits.maxPostEventHours} h post-event per event; {limits.eventsPerAccount} provisioned event per account at a time; up to {max} overlapping events platform-wide. Faster reporting, longer studies and more devices: <a href="/pricing">coming soon</a>.</p>}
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
