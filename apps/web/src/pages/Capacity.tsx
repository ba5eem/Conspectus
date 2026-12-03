import { useEffect, useState } from 'react';
import { api, errorText, fmt } from '../api';

/** Capacity UI (S25): availability calendar, waiting list, event allowance. */

export function CapacityCalendar({ cal, onPick }: { cal: any; onPick?: (date: string) => void }) {
  return (
    <div className="calendar" data-testid="capacity-calendar" role="group" aria-label="Capacity by day">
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
