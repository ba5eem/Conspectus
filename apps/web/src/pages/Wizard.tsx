import { useEffect, useMemo, useState } from 'react';
import { SCHEMA_PRESETS } from '#shared/templates.ts';
import { api, errorText, fmt, navigate } from '../api';
import { MapView } from '../MapView';

/**
 * Guided event creation (S23, SPEC §8): basics → schedule (live capacity check) → devices and data →
 * map → access → review. Calls the existing endpoints: POST /api/events, then visibility and team
 * invitations for the new event. Nothing is reserved until the final step.
 */
const STEPS = ['Basics', 'Schedule', 'Devices & data', 'Map', 'Access', 'Review'] as const;
const toLocalInput = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
const slugify = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/-{2,}/g, '-').slice(0, 40);
const zones = (() => { try { return (Intl as any).supportedValuesOf('timeZone') as string[]; } catch { return ['UTC']; } })();

export function CreateWizard({ templates, limits, onCreated }: { templates: any[]; limits: any; onCreated?: () => void }) {
  const tomorrow = new Date(Date.now() + 86400_000);
  tomorrow.setMinutes(0, 0, 0);
  const [step, setStep] = useState(0);
  const [f, setF] = useState({
    templateId: '', name: '', slug: '', slugTouched: false, description: '',
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, startsAt: toLocalInput(tomorrow), endsAt: toLocalInput(new Date(tomorrow.getTime() + 2 * 86400_000)), preflightDays: 2,
    expectedDevices: 10, expectedIntervalSeconds: 10, schemaPreset: '', lat: 10.3105, lon: 123.9784, zoom: 13,
    visibility: 'private', invites: [] as { email: string; role: 'admin' | 'observer' }[], inviteEmail: '', inviteRole: 'observer' as 'admin' | 'observer',
  });
  const [cap, setCap] = useState<any>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [waitMsg, setWaitMsg] = useState('');
  const [tried, setTried] = useState(-1); // errors appear only after trying to continue from a step
  const set = (k: string, v: any) => setF((x) => ({ ...x, [k]: v }));
  const template = templates.find((t) => t.id === f.templateId);
  const preset = SCHEMA_PRESETS.find((p) => p.id === f.schemaPreset);

  // Live capacity check for the chosen window (nothing is reserved until "Reserve and schedule").
  useEffect(() => {
    const t = setTimeout(() => {
      const qs = new URLSearchParams({ startsAt: new Date(f.startsAt).toISOString(), endsAt: new Date(f.endsAt).toISOString(), preflightDays: String(f.preflightDays) });
      api.get(`/api/events/capacity-check?${qs}`).then(setCap, () => setCap(null));
    }, 300);
    return () => clearTimeout(t);
  }, [f.startsAt, f.endsAt, f.preflightDays]);

  function pickTemplate(id: string) {
    const t = templates.find((x) => x.id === id);
    const c = t?.contents ?? {};
    setF((x) => ({ ...x, templateId: id, ...(c.mapCenter ? { lat: c.mapCenter.lat, lon: c.mapCenter.lon, zoom: c.mapCenter.zoom } : {}),
      ...(c.timezone && c.timezone !== 'UTC' ? { timezone: c.timezone } : {}), ...(c.preflightDays != null ? { preflightDays: c.preflightDays } : {}),
      ...(c.expectedDevices ? { expectedDevices: Math.min(c.expectedDevices, limits?.maxDevicesPerEvent ?? 100) } : {}) }));
  }

  const minInterval = limits?.minReportIntervalSeconds ?? 10;
  const liveHours = (new Date(f.endsAt).getTime() - new Date(f.startsAt).getTime()) / 3600_000;
  const stepErrors: string[] = useMemo(() => {
    switch (STEPS[step]) {
      case 'Basics': return [!f.name.trim() && 'Give the event a name.', !/^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/.test(f.slug) && 'The address needs 3–40 lowercase letters, digits or hyphens.'].filter(Boolean) as string[];
      case 'Schedule': return cap && !cap.available ? cap.problems : liveHours <= 0 ? ['The end must be after the start.'] : [];
      case 'Devices & data': return [
        f.expectedDevices > (limits?.maxDevicesPerEvent ?? 100) && `The free beta allows ${limits?.maxDevicesPerEvent ?? 100} devices.`,
        Number(f.expectedIntervalSeconds) < minInterval && `The free beta allows one reading per device every ${minInterval} s. Faster reporting is planned for paid tiers (see Pricing).`,
      ].filter(Boolean) as string[];
      case 'Access': return f.inviteEmail ? ['Add or clear the collaborator email first.'] : [];
      default: return [];
    }
  }, [step, f, cap, limits, liveHours]);

  async function create() {
    setBusy(true); setError('');
    try {
      const r = await api.post('/api/events', {
        name: f.name.trim(), slug: f.slug, description: f.description, timezone: f.timezone,
        startsAt: new Date(f.startsAt).toISOString(), endsAt: new Date(f.endsAt).toISOString(), preflightDays: Number(f.preflightDays),
        expectedDevices: Number(f.expectedDevices), expectedIntervalSeconds: Number(f.expectedIntervalSeconds),
        mapCenter: { lat: Number(f.lat), lon: Number(f.lon), zoom: Number(f.zoom) },
        ...(f.templateId ? { templateId: f.templateId } : {}), ...(preset ? { schema: preset.schema } : {}),
      });
      const id = r.event.id;
      const follow: string[] = [];
      if (f.visibility === 'public') await api.patch(`/api/events/${id}/visibility`, { visibility: 'public' }).catch((e) => follow.push(`visibility: ${errorText(e)}`));
      for (const inv of f.invites) await api.post(`/api/events/${id}/members`, inv).catch((e) => follow.push(`${inv.email}: ${errorText(e)}`));
      onCreated?.();
      navigate(`/app/events/${id}${follow.length ? '?setup=partial' : ''}`);
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }

  const next = () => { if (stepErrors.length) { setTried(step); return; } setTried(-1); setStep((s) => Math.min(s + 1, STEPS.length - 1)); };
  return (
    <section className="card wizard" data-testid="create-wizard" aria-labelledby="wizard-title">
      <h2 id="wizard-title">Schedule a research event</h2>
      <ol className="steps" aria-label="Steps">{STEPS.map((s, i) => (
        <li key={s} className={i === step ? 'current' : i < step ? 'done' : ''} aria-current={i === step ? 'step' : undefined}>
          <button type="button" className="linkish" disabled={i > step} onClick={() => setStep(i)}>{i + 1}. {s}</button></li>))}</ol>

      {STEPS[step] === 'Basics' && <div className="form">
        <label>Start from a template<select value={f.templateId} onChange={(e) => pickTemplate(e.target.value)} data-testid="template-select">
          <option value="">Blank event</option>
          <optgroup label="Starter templates">{templates.filter((t) => t.builtIn).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</optgroup>
          {templates.some((t) => !t.builtIn) && <optgroup label="Your templates">{templates.filter((t) => !t.builtIn).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</optgroup>}
        </select></label>
        {template && <p className="muted small" data-testid="template-summary">{template.description || `${template.contents.fields} fields, ${template.contents.groups} groups, ${template.contents.geofences} geofences, ${template.contents.rules} rules`}. Applied automatically when the event's environment is ready.</p>}
        <label>Name<input required value={f.name} onChange={(e) => setF((x) => ({ ...x, name: e.target.value, slug: x.slugTouched ? x.slug : slugify(e.target.value) }))} placeholder="Coastal drone survey" /></label>
        <label>Event address<span className="slug-field"><input required value={f.slug} onChange={(e) => setF((x) => ({ ...x, slug: e.target.value.toLowerCase(), slugTouched: true }))} placeholder="coastal-survey" aria-describedby="slug-help" /><span className="muted small">.{location.hostname}</span></span>
          <span id="slug-help" className="muted small">Devices send data to this address. Lowercase letters, digits and hyphens.</span></label>
        <label>Description<textarea value={f.description} onChange={(e) => set('description', e.target.value)} rows={2} placeholder="What is being studied, by whom" /></label>
      </div>}

      {STEPS[step] === 'Schedule' && <div className="form">
        <div className="row">
          <label>Time zone<select value={f.timezone} onChange={(e) => set('timezone', e.target.value)}>{(zones.includes(f.timezone) ? zones : [f.timezone, ...zones]).map((z) => <option key={z}>{z}</option>)}</select></label>
          <label>Preflight (days)<input type="number" min={0} max={limits?.maxPreflightDays ?? 7} value={f.preflightDays} onChange={(e) => set('preflightDays', e.target.value)} /></label>
        </div>
        <div className="row">
          <label>Live operation starts<input type="datetime-local" required value={f.startsAt} onChange={(e) => set('startsAt', e.target.value)} /></label>
          <label>…and ends<input type="datetime-local" required value={f.endsAt} onChange={(e) => set('endsAt', e.target.value)} /></label>
        </div>
        <p className="muted small">Times are in your browser's zone; the dashboard shows them in the event zone. Preflight is for connecting and testing devices; data measured then is marked as test data. After the end you have {limits?.maxPostEventHours ?? 48} h to analyse and export before the environment is destroyed.</p>
        <div className={`capacity ${cap ? (cap.available ? 'ok' : 'bad') : ''}`} data-testid="capacity-check" role="status">
          {!cap ? 'Checking capacity…' : cap.available
            ? <>Capacity available: the environment would run from {fmt(cap.window.provisionAt)} to {fmt(cap.window.expiresAt)} ({cap.platform.reserved}/{cap.platform.max} environments reserved in that window).</>
            : <ul>{cap.problems.map((p: string) => <li key={p}>{p}</li>)}</ul>}
        </div>
        {cap && !cap.available && <div className="alternatives" data-testid="alternatives">
          {cap.alternatives?.length > 0 && <><p className="small">Next available windows of the same length:</p>
            <div className="row wrap">{cap.alternatives.map((a: any) => (
              <button type="button" key={a.startsAt} className="ghost small-btn" onClick={() => setF((x) => ({ ...x, startsAt: toLocalInput(new Date(a.startsAt)), endsAt: toLocalInput(new Date(a.endsAt)) }))}>
                {fmt(a.startsAt, f.timezone)} → {fmt(a.endsAt, f.timezone)}</button>))}</div></>}
          <button type="button" className="ghost small-btn" data-testid="join-waitlist" onClick={async () => {
            try { await api.post('/api/waitlist', { startsAt: new Date(f.startsAt).toISOString(), endsAt: new Date(f.endsAt).toISOString(), preflightDays: Number(f.preflightDays), note: f.name }); setError(''); setWaitMsg('Added to the waiting list: you will get an email if this window frees up.'); }
            catch (e) { setError(errorText(e)); }
          }}>Join the waiting list for this window</button>
          {waitMsg && <p className="small" role="status">{waitMsg}</p>}
        </div>}
      </div>}

      {STEPS[step] === 'Devices & data' && <div className="form">
        <div className="row">
          <label>Expected devices<input type="number" min={1} max={limits?.maxDevicesPerEvent ?? 100} value={f.expectedDevices} onChange={(e) => set('expectedDevices', e.target.value)} /></label>
          <label>Each reports every (s)<input type="number" min={minInterval} max={86400} value={f.expectedIntervalSeconds} onChange={(e) => set('expectedIntervalSeconds', e.target.value)} /></label>
        </div>
        <p className="muted small">About {Math.round((Number(f.expectedDevices) * 3600) / Math.max(1, Number(f.expectedIntervalSeconds))).toLocaleString()} messages per hour. The interval also decides when a device counts as offline (3 missed reports). The free beta accepts one reading per device every {minInterval} s at most (devices may buffer and upload later); faster reporting: <a href="/pricing">Pricing</a>.</p>
        <label>Telemetry fields<select value={f.schemaPreset} onChange={(e) => set('schemaPreset', e.target.value)} data-testid="schema-preset">
          <option value="">{template ? 'From the template' : 'Define later on the Schema tab'}</option>
          {SCHEMA_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.schema.fields.length} fields)</option>)}
        </select></label>
        {preset && <p className="small muted">{preset.schema.fields.map((x) => `${x.label ?? x.name}${x.unit ? ` (${x.unit})` : ''}`).join(' · ')}</p>}
      </div>}

      {STEPS[step] === 'Map' && <div>
        <p className="muted small">Click the map to set where the event happens; zoom to the area you want to see first.</p>
        <div className="wizard-map"><MapView center={{ lat: Number(f.lat), lon: Number(f.lon), zoom: Number(f.zoom) }} devices={[{ deviceId: 'centre', position: { lat: Number(f.lat), lon: Number(f.lon) }, online: true, values: {} }]}
          geofences={[]} selected={null} onSelect={() => {}} drawing draft={[]} onDraftPoint={([lon, lat]) => setF((x) => ({ ...x, lat: Number(lat.toFixed(5)), lon: Number(lon.toFixed(5)) }))} /></div>
        <div className="row">
          <label>Latitude<input type="number" step="any" value={f.lat} onChange={(e) => set('lat', e.target.value)} /></label>
          <label>Longitude<input type="number" step="any" value={f.lon} onChange={(e) => set('lon', e.target.value)} /></label>
          <label>Zoom<input type="number" min={0} max={20} value={f.zoom} onChange={(e) => set('zoom', e.target.value)} /></label>
        </div>
      </div>}

      {STEPS[step] === 'Access' && <div className="form">
        <fieldset><legend className="small muted">Visibility</legend>
          <label className="check"><input type="radio" name="vis" checked={f.visibility === 'private'} onChange={() => set('visibility', 'private')} /> Private: only you and invited collaborators (recommended)</label>
          <label className="check"><input type="radio" name="vis" checked={f.visibility === 'public'} onChange={() => set('visibility', 'public')} /> Public read-only page: device positions and status. You choose any extra fields later in Settings, and the page shows exactly what is public.</label>
        </fieldset>
        <fieldset><legend className="small muted">Collaborators</legend>
          <div className="row">
            <input type="email" placeholder="colleague@university.edu" value={f.inviteEmail} onChange={(e) => set('inviteEmail', e.target.value)} aria-label="Collaborator email" />
            <select value={f.inviteRole} onChange={(e) => set('inviteRole', e.target.value)} aria-label="Role"><option value="observer">Observer (read-only)</option><option value="admin">Administrator</option></select>
            <button type="button" className="ghost small-btn" disabled={!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.inviteEmail)} onClick={() => setF((x) => ({ ...x, invites: [...x.invites.filter((i) => i.email !== x.inviteEmail.trim().toLowerCase()), { email: x.inviteEmail.trim().toLowerCase(), role: x.inviteRole }], inviteEmail: '' }))}>Add</button>
          </div>
          <ul className="small">{f.invites.map((i) => <li key={i.email}>{i.email} · {i.role === 'admin' ? 'administrator' : 'observer'} <button type="button" className="ghost small-btn" onClick={() => setF((x) => ({ ...x, invites: x.invites.filter((y) => y.email !== i.email) }))} aria-label={`Remove ${i.email}`}>×</button></li>)}</ul>
          <p className="muted small">Invitations are emailed when you schedule the event. You can change roles or revoke access any time on the Team tab.</p>
        </fieldset>
      </div>}

      {STEPS[step] === 'Review' && <div>
        <table className="kv"><tbody>
          <tr><th>Event</th><td><strong>{f.name}</strong> · {f.slug}.{location.hostname}</td></tr>
          <tr><th>Live</th><td>{fmt(new Date(f.startsAt).toISOString(), f.timezone)} → {fmt(new Date(f.endsAt).toISOString(), f.timezone)} ({Math.round(liveHours)} h, {f.timezone})</td></tr>
          <tr><th>Environment</th><td>{cap ? `${fmt(cap.window.provisionAt, f.timezone)} → ${fmt(cap.window.expiresAt, f.timezone)}, then destroyed with a deletion receipt` : '—'}</td></tr>
          <tr><th>Devices</th><td>{f.expectedDevices} reporting every {f.expectedIntervalSeconds} s</td></tr>
          <tr><th>Setup</th><td>{template ? `Template: ${template.name}` : 'Blank'}{preset ? ` · fields: ${preset.name}` : ''}</td></tr>
          <tr><th>Access</th><td>{f.visibility === 'public' ? 'Public read-only page' : 'Private'}{f.invites.length ? ` · ${f.invites.length} collaborator(s)` : ''}</td></tr>
        </tbody></table>
        {cap && !cap.available && <ul className="error small">{cap.problems.map((p: string) => <li key={p}>{p}</li>)}</ul>}
      </div>}

      {stepErrors.length > 0 && (tried === step || STEPS[step] === 'Schedule') && <div role="alert"><ul className="error small">{stepErrors.map((e) => <li key={e}>{e}</li>)}</ul></div>}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="row between wizard-nav">
        <button type="button" className="ghost" disabled={step === 0} onClick={() => setStep((s) => s - 1)}>Back</button>
        {step < STEPS.length - 1
          ? <button type="button" onClick={next} data-testid="wizard-next">Next</button>
          : <button type="button" onClick={create} disabled={busy || (cap && !cap.available)} data-testid="wizard-create">{busy ? 'Scheduling…' : 'Reserve and schedule'}</button>}
      </div>
    </section>
  );
}
