import { useEffect, useMemo, useState } from 'react';
import { BUILTIN_TEMPLATES, SCHEMA_PRESETS } from '#shared/templates.ts';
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
/** Default map area for new events (issues #25, #30): Venice and its lagoon. */
export const DEFAULT_MAP = { lat: 45.4044247, lon: 12.222526, zoom: 11 };
const HOUR = 3600_000;
/** Earliest sensible start: the next quarter hour, at least 5 minutes from now (issue #32). */
const earliestStart = () => { const d = new Date(Date.now() + 5 * 60_000); d.setMinutes(Math.ceil(d.getMinutes() / 15) * 15, 0, 0); return d; };
const INTERVALS: [number, string][] = [[10, '10 s'], [20, '20 s'], [30, '30 s'], [60, '1 min'], [300, '5 min'], [600, '10 min'], [1800, '30 min'], [3600, '1 h']];
const DEVICE_PRESETS = [1, 5, 10, 25, 50, 100];
const fmtDuration = (h: number) => (h >= 24 && h % 24 === 0 ? `${h / 24} day${h === 24 ? '' : 's'}` : `${Math.round(h)} h`);

export function CreateWizard({ templates, limits, onCreated, pickedDate }: { templates: any[]; limits: any; onCreated?: () => void; pickedDate?: { date: string; at: number } | null }) {
  const tomorrow = new Date(Date.now() + 86400_000);
  tomorrow.setHours(9, 0, 0, 0);
  const maxLiveH = limits?.maxLiveHours ?? 72;
  const maxDevices = limits?.maxDevicesPerEvent ?? 100;
  const [step, setStep] = useState(0);
  const [f, setF] = useState({
    templateId: '', name: '', slug: '', slugTouched: false, description: '',
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, startsAt: toLocalInput(tomorrow), endsAt: toLocalInput(new Date(tomorrow.getTime() + 72 * HOUR)), preflightDays: 2,
    expectedDevices: 10, expectedIntervalSeconds: 10, schemaPreset: '', lat: DEFAULT_MAP.lat, lon: DEFAULT_MAP.lon, zoom: DEFAULT_MAP.zoom,
    visibility: 'private', invites: [] as { email: string; role: 'admin' | 'observer' }[], inviteEmail: '', inviteRole: 'observer' as 'admin' | 'observer',
  });
  const [cap, setCap] = useState<any>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [waitMsg, setWaitMsg] = useState('');
  const [tried, setTried] = useState(-1); // errors appear only after trying to continue from a step
  const [note, setNote] = useState<{ field: string; text: string } | null>(null);
  const set = (k: string, v: any) => setF((x) => ({ ...x, [k]: v }));

  /** Start changes keep the event length (at most the beta's live limit); past starts move to the earliest start. */
  function setStart(value: string) {
    if (!value) return;
    let start = new Date(value);
    let msg = '';
    if (start.getTime() < Date.now()) { start = earliestStart(); msg = 'The start can’t be in the past, so it was moved to the earliest available time.'; }
    setF((x) => {
      const len = Math.min(Math.max(new Date(x.endsAt).getTime() - new Date(x.startsAt).getTime(), HOUR), maxLiveH * HOUR);
      return { ...x, startsAt: toLocalInput(start), endsAt: toLocalInput(new Date(start.getTime() + len)) };
    });
    setNote(msg ? { field: 'start', text: msg } : null);
  }
  /** Ends beyond the free beta's live limit are capped, with a pointer to pricing (issue #27). */
  function setEnd(value: string) {
    if (!value) return;
    const start = new Date(f.startsAt).getTime();
    let end = new Date(value).getTime();
    let msg = '';
    if (end - start > maxLiveH * HOUR) { end = start + maxLiveH * HOUR; msg = `Free beta events run for up to ${fmtDuration(maxLiveH)}, so the end was set to ${fmtDuration(maxLiveH)} after the start.`; }
    else if (end <= start) { end = start + HOUR; msg = 'The end must be after the start.'; }
    set('endsAt', toLocalInput(new Date(end)));
    setNote(msg ? { field: 'end', text: msg } : null);
  }
  // A day picked on the availability calendar (issue #28) starts the event that morning (or as soon as possible today).
  useEffect(() => {
    if (!pickedDate) return;
    const [y, m, d] = pickedDate.date.split('-').map(Number);
    const at = new Date(y, m - 1, d, 9, 0, 0, 0);
    setStart(toLocalInput(at.getTime() < Date.now() ? earliestStart() : at));
    setNote(null);
    setStep(1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickedDate?.at]);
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
      ...(c.expectedDevices ? { expectedDevices: Math.min(c.expectedDevices, maxDevices) } : {}) }));
  }

  const minInterval = limits?.minReportIntervalSeconds ?? 10;
  const liveHours = (new Date(f.endsAt).getTime() - new Date(f.startsAt).getTime()) / 3600_000;
  const stepErrors: string[] = useMemo(() => {
    switch (STEPS[step]) {
      case 'Basics': return [!f.name.trim() && 'Give the event a name.', !/^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/.test(f.slug) && 'The address needs 3–40 lowercase letters, digits or hyphens.'].filter(Boolean) as string[];
      case 'Schedule': return cap && !cap.available ? cap.problems : liveHours <= 0 ? ['The end must be after the start.'] : new Date(f.startsAt).getTime() < Date.now() ? ['The start can’t be in the past.'] : [];
      case 'Devices & data': return [
        (Number(f.expectedDevices) < 1 || !Number.isFinite(Number(f.expectedDevices))) && 'Expect at least one device.',
        f.expectedDevices > maxDevices && `The free beta allows ${maxDevices} devices.`,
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
          <label>Live operation starts<input type="datetime-local" required min={toLocalInput(new Date())} value={f.startsAt} onChange={(e) => setStart(e.target.value)} data-testid="starts-at" /></label>
          <label>…and ends<input type="datetime-local" required min={f.startsAt} max={toLocalInput(new Date(new Date(f.startsAt).getTime() + maxLiveH * HOUR))} value={f.endsAt} onChange={(e) => setEnd(e.target.value)} data-testid="ends-at" /></label>
        </div>
        <div className="row wrap duration-pills" role="group" aria-label="Event length">
          {[6, 12, 24, 48, 72].filter((h) => h <= maxLiveH).map((h) => {
            const on = Math.abs(liveHours - h) < 0.01;
            return <button type="button" key={h} className={`chip${on ? ' on' : ''}`} aria-pressed={on} onClick={() => { set('endsAt', toLocalInput(new Date(new Date(f.startsAt).getTime() + h * HOUR))); setNote(null); }}>{fmtDuration(h)}</button>;
          })}
          <span className="muted small">Free beta: up to {fmtDuration(maxLiveH)} live. Longer studies: <a href="/pricing">Pricing</a>.</span>
        </div>
        {note && <p className="small notice-inline" role="status" data-testid="schedule-note">{note.text}{note.field === 'end' && <> <a href="/pricing">See pricing</a></>}</p>}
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
        <fieldset className="pick" data-testid="device-count"><legend>Expected devices</legend>
          <div className="row wrap">
            {DEVICE_PRESETS.filter((n) => n <= maxDevices).map((n) => <button type="button" key={n} className={`chip${Number(f.expectedDevices) === n ? ' on' : ''}`} aria-pressed={Number(f.expectedDevices) === n} onClick={() => set('expectedDevices', n)}>{n}</button>)}
            <label className="inline-num">Other<input type="number" min={1} max={maxDevices} value={f.expectedDevices}
              onChange={(e) => { const n = Number(e.target.value); set('expectedDevices', Math.min(n, maxDevices)); setNote(n > maxDevices ? { field: 'devices', text: `The free beta allows up to ${maxDevices} devices per event.` } : null); }} aria-label="Expected devices" /></label>
          </div>
          {note?.field === 'devices' && <p className="small notice-inline" role="status">{note.text} More devices: <a href="/pricing">Pricing</a>.</p>}
        </fieldset>
        <fieldset className="pick" data-testid="interval-pick"><legend>Each device reports every</legend>
          <div className="row wrap">
            {INTERVALS.filter(([v]) => v >= minInterval).map(([v, label]) => <button type="button" key={v} className={`chip${Number(f.expectedIntervalSeconds) === v ? ' on' : ''}`} aria-pressed={Number(f.expectedIntervalSeconds) === v} onClick={() => set('expectedIntervalSeconds', v)}>{label}</button>)}
          </div>
          <p className="muted small">About {Math.round((Number(f.expectedDevices) * 3600) / Math.max(1, Number(f.expectedIntervalSeconds))).toLocaleString()} readings per hour. A device counts as offline after 3 missed reports. The free beta accepts one reading per device every {minInterval} s at most (devices may buffer and upload later). Faster reporting: <a href="/pricing">Pricing</a>.</p>
        </fieldset>
        <label>Telemetry fields<select value={f.schemaPreset} onChange={(e) => set('schemaPreset', e.target.value)} data-testid="schema-preset">
          <option value="">{template ? `Use the fields from “${template.name}”` : 'I’ll define fields later (Setup tab)'}</option>
          {SCHEMA_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.schema.fields.length} fields)</option>)}
        </select></label>
        <p className="muted small">{template && !preset ? 'The template you picked in step 1 already includes its fields. ' : ''}Pick a preset to start from typical fields; you can add, rename or remove fields any time on the event's Setup tab.</p>
        <FieldPreview fields={(preset?.schema.fields ?? (template && !preset ? templateFields(template) : null)) as any[] | null} />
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

      {STEPS[step] === 'Review' && <div className="review" data-testid="review">
        <div className="review-head"><strong>{f.name || 'Untitled event'}</strong><code>{f.slug}.{location.hostname}</code>{f.description && <p className="muted small">{f.description}</p>}</div>
        <div className="review-grid">
          <ReviewBlock title="Live" value={fmtDuration(liveHours)} detail={`${fmt(new Date(f.startsAt).toISOString(), f.timezone)} → ${fmt(new Date(f.endsAt).toISOString(), f.timezone)}`} />
          <ReviewBlock title="Environment" value={cap ? 'Reserved on scheduling' : 'Checking…'} detail={cap ? `${fmt(cap.window.provisionAt, f.timezone)} → ${fmt(cap.window.expiresAt, f.timezone)}, then destroyed with a receipt` : ''} />
          <ReviewBlock title="Devices" value={`${f.expectedDevices}`} detail={`reporting every ${INTERVALS.find(([v]) => v === Number(f.expectedIntervalSeconds))?.[1] ?? `${f.expectedIntervalSeconds} s`}`} />
          <ReviewBlock title="Fields" value={preset ? `${preset.schema.fields.length} fields` : template ? 'From template' : 'Later'} detail={preset ? preset.name : template ? template.name : 'Define on the Setup tab'} />
          <ReviewBlock title="Map" value={`${Number(f.lat).toFixed(3)}, ${Number(f.lon).toFixed(3)}`} detail={`zoom ${f.zoom}`} />
          <ReviewBlock title="Access" value={f.visibility === 'public' ? 'Public page' : 'Private'} detail={f.invites.length ? `${f.invites.length} collaborator${f.invites.length > 1 ? 's' : ''}` : 'Only you'} />
        </div>
        <div className="pill-row"><span className="pill">{f.timezone}</span><span className="pill">{f.preflightDays} day{Number(f.preflightDays) === 1 ? '' : 's'} preflight</span><span className="pill">{limits?.maxPostEventHours ?? 48} h to analyse and export</span>{template && <span className="pill">Template: {template.name}</span>}</div>
        {new Date(f.startsAt).getTime() < Date.now() && <p className="small notice-inline" role="status">The start time has passed while you were filling this in. <button type="button" className="ghost small-btn" onClick={() => { setStart(toLocalInput(earliestStart())); setNote(null); }}>Start as soon as possible</button></p>}
        {cap && !cap.available && <ul className="error small">{cap.problems.map((p: string) => <li key={p}>{p}</li>)}</ul>}
      </div>}

      {stepErrors.length > 0 && (tried === step || STEPS[step] === 'Schedule') && <div role="alert"><ul className="error small">{stepErrors.map((e) => <li key={e}>{e}</li>)}</ul></div>}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="row between wizard-nav">
        <button type="button" className="ghost" disabled={step === 0} onClick={() => setStep((s) => s - 1)}>Back</button>
        {step < STEPS.length - 1
          ? <button type="button" onClick={next} data-testid="wizard-next">Next</button>
          : <button type="button" onClick={create} disabled={busy || (cap && !cap.available) || new Date(f.startsAt).getTime() < Date.now()} data-testid="wizard-create">{busy ? 'Scheduling…' : 'Reserve and schedule'}</button>}
      </div>
    </section>
  );
}

function ReviewBlock({ title, value, detail }: { title: string; value: string; detail?: string }) {
  return <div className="review-block"><span className="review-title">{title}</span><strong>{value}</strong>{detail && <span className="muted small">{detail}</span>}</div>;
}

/** Field list of a template (the template summary only has counts; the blueprint schema when present). */
function templateFields(t: any): any[] | null { return (BUILTIN_TEMPLATES.find((b) => b.id === t?.id)?.blueprint.schema?.fields as any[] | undefined) ?? null; }

/** What the chosen fields will look like on a device panel (issue #29): one tile per field with a sample value. */
function FieldPreview({ fields }: { fields: any[] | null }) {
  if (!fields?.length) return null;
  const sample = (x: any): string => {
    if (x.enum?.length) return String(x.enum[0]);
    if (x.type === 'boolean') return 'true';
    if (x.type === 'string') return '—';
    const lo = x.min ?? 0, hi = x.max ?? (x.unit === '%' ? 100 : lo + 50);
    const v = /lat/i.test(x.name) ? 45.4344 : /lon/i.test(x.name) ? 12.3388 : lo + (hi - lo) * 0.68;
    const digits = /lat|lon/i.test(x.name) ? 4 : Math.abs(v) < 10 ? 2 : Math.abs(v) < 100 ? 1 : 0;
    return `${v.toFixed(digits)}${x.unit ? ` ${x.unit}` : ''}`;
  };
  return (
    <div className="field-preview" data-testid="field-preview" aria-label="Preview of the device panel">
      <span className="small muted">How a device will look</span>
      <div className="field-tiles">{fields.slice(0, 12).map((x) => (
        <div key={x.name} className="field-tile"><span className="field-name">{x.label ?? x.name}</span><strong>{sample(x)}</strong>
          {x.type === 'number' && x.min != null && x.max != null && <span className="field-bar"><span style={{ width: '68%' }} /></span>}
          <span className="field-type">{x.type}{x.warningMin != null ? ` · warn < ${x.warningMin}` : x.warningMax != null ? ` · warn > ${x.warningMax}` : ''}</span></div>))}
      </div>
    </div>
  );
}
