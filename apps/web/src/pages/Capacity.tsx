import { useEffect, useMemo, useState } from 'react';
import { api, errorText, fmt } from '../api';

/** Capacity UI (S25): availability calendar, waiting list, event allowance. */

export function CapacityCalendar({ cal, onPick, testId = 'capacity-calendar', label = 'Capacity by day' }: { cal: any; onPick?: (date: string) => void; testId?: string; label?: string }) {
  return (
    <div className="calendar" data-testid={testId} role="group" aria-label={label}>
      {cal.days.map((d: any) => {
        const level = d.available === 0 ? 'full' : d.reserved === 0 ? 'free' : 'partial';
        return (
          <button type="button" key={d.date} aria-label={`${d.date}: ${d.available} of ${d.max} environments free${d.mine ? ', includes your reservation' : ''}${onPick ? '. Start an event on this day' : ''}`} className={`cal-day ${level} ${d.mine ? 'mine' : ''}`} disabled={!onPick}
            title={`${d.date}: ${d.reserved}/${d.max} environments reserved${d.mine ? ' (including yours)' : ''}`} onClick={() => onPick?.(d.date)}>
            <span className="cal-dow">{new Date(`${d.date}T00:00:00Z`).toLocaleDateString(undefined, { weekday: 'narrow', timeZone: 'UTC' })}</span>
            <span className="cal-num">{Number(d.date.slice(8))}</span>
          </button>
        );
      })}
      <p className="cal-legend small muted"><span className="cal-key free" /> free <span className="cal-key partial" /> partly reserved <span className="cal-key full" /> full <span className="cal-key mine" /> your reservation · Windows include preflight and the 48 h post-event period.</p>
    </div>
  );
}

/**
 * A sample calendar (GitHub issue #28) so people can see what a busy month looks like. Fixed, made-up data
 * starting today, always labelled as an example: the real calendar never shows reservations that don't exist.
 */
const EXAMPLE_PATTERN = [0, 0, 1, 2, 2, 1, 0, 0, 0, 3, 4, 4, 2, 0, 1, 1, 0, 0, 2, 3, 3, 1, 0, 0, 0, 1, 4, 2];
export function exampleCalendar(today = new Date()) {
  const max = 4;
  const start = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  return {
    days: EXAMPLE_PATTERN.map((reserved, i) => ({
      date: new Date(start + i * 86400_000).toISOString().slice(0, 10), max, reserved, available: max - reserved, mine: i >= 18 && i <= 20,
    })),
  };
}

export function ExampleCalendar() {
  const cal = useMemo(() => exampleCalendar(), []);
  return (
    <div className="example-cal" data-testid="example-calendar">
      <p className="small"><span className="badge">Example</span> Sample data, not real bookings: a platform with 4 event environments, some days partly reserved, some full, and a reservation of your own.</p>
      <CapacityCalendar cal={cal} testId="example-calendar-days" label="Example availability calendar (sample data)" />
    </div>
  );
}

export function CapacityPanel({ onPick }: { onPick?: (date: string) => void } = {}) {
  const [cal, setCal] = useState<any>(null);
  const [wait, setWait] = useState<any[]>([]);
  const [msg, setMsg] = useState('');
  const load = () => { api.get('/api/capacity/calendar?days=42').then(setCal, () => {}); api.get('/api/waitlist').then((r) => setWait(r.entries), () => {}); };
  useEffect(() => { load(); }, []);
  const cancel = async (id: string) => { try { await api.del(`/api/waitlist/${id}`); load(); } catch (e) { setMsg(errorText(e)); } };
  if (!cal) return null;
  return (
    <section className="card">
      <h3>Availability</h3>
      <CapacityCalendar cal={cal} onPick={onPick} />
      {onPick && <p className="small muted">Pick a day to start a new event on it.</p>}
      <details className="small"><summary>What does a busy calendar look like?</summary><ExampleCalendar /></details>
      {wait.filter((w) => ['waiting', 'offered'].includes(w.status)).length > 0 && <>
        <h4>Your waiting list</h4>
        <ul className="recent small" data-testid="waitlist">{wait.filter((w) => ['waiting', 'offered'].includes(w.status)).map((w) => (
          <li key={w.id}>{fmt(w.startsAt)} → {fmt(w.endsAt)} · <strong>{w.status === 'offered' ? `available until ${fmt(w.offerExpiresAt)}: schedule it now` : 'waiting'}</strong>
            <button className="ghost small-btn" onClick={() => cancel(w.id)}>Leave</button></li>))}</ul></>}
      {msg && <p className="error small">{msg}</p>}
    </section>
  );
}

/** Ingestion allowance and storage for a live event (Overview). */
export function AllowancePanel({ ev }: { ev: any }) {
  const [a, setA] = useState<any>(null);
  useEffect(() => { const load = () => api.get(`/api/events/${ev.id}/capacity`).then(setA, () => {}); load(); const t = setInterval(load, 10_000); return () => clearInterval(t); }, [ev.id]);
  if (!a?.live) return null;
  const pct = Math.min(100, (a.storageBytes / a.storageQuotaBytes) * 100);
  const label: Record<string, string> = {
    reserved: 'Reserved rate (the platform is busy; your reservation is guaranteed)',
    opportunistic: 'Extra capacity available: higher rates allowed while the platform has room',
    protected: 'Infrastructure protection: held to the reserved rate',
    paused: 'Ingestion paused to protect the platform',
  };
  return (
    <div className="card allowance" data-testid="allowance">
      <h3>Ingestion allowance</h3>
      <p className={`small tier-${a.tier}`}><strong>{label[a.tier]}</strong>{a.reason ? `: ${a.reason}` : ''}</p>
      <table className="kv small"><tbody>
        <tr><th>Current limit</th><td className="tabular">{a.limitPer10s} messages / 10 s ({a.usedThisWindow} used this window)</td></tr>
        <tr><th>Reserved</th><td className="tabular">{a.reservedPer10s} / 10 s (from expected devices × reporting interval)</td></tr>
        <tr><th>Per device</th><td className="tabular">300 / 10 s</td></tr>
        <tr><th>Storage</th><td><span className="gauge"><span><span style={{ width: `${pct}%` }} /></span><em>{Math.round(a.storageBytes / 1048576)} / {Math.round(a.storageQuotaBytes / 1048576)} MiB</em></span></td></tr>
        <tr><th>Processing backlog</th><td className="tabular">{a.backlog} messages</td></tr>
      </tbody></table>
    </div>
  );
}
