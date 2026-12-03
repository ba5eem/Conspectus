import { useEffect, useState } from 'react';
import { api, fmt } from '../api';
import { Logo } from '../Logo';

/** Public system status (ADR 0020): service availability only, no infrastructure details. */
const LABEL: Record<string, string> = { operational: 'All systems operational', degraded: 'Some services are degraded', outage: 'Major outage', maintenance: 'Scheduled maintenance' };
const COMP: Record<string, string> = { operational: 'Operational', down: 'Unavailable', maintenance: 'Maintenance', unknown: 'No data yet' };

export function StatusPage() {
  const [s, setS] = useState<any>(null);
  const [err, setErr] = useState(false);
  useEffect(() => { const f = () => api.get('/api/status').then((x) => { setS(x); setErr(false); }, () => setErr(true)); f(); const t = setInterval(f, 30_000); return () => clearInterval(t); }, []);
  return (
    <div className="shell">
      <header className="topbar"><a href="/" className="brand"><Logo size={24} /> <span className="brand-word">Conspectus</span></a><span className="small topbar-note">System status</span></header>
      <main className="content status-page">
        {err && !s && <div className="card notice"><h2>Status unavailable</h2><p className="muted">The status service can't be reached, which usually means Conspectus itself is down.</p></div>}
        {s && (
          <>
            <div className={`card status-overall ${s.overall}`} data-testid="status-overall"><h1>{LABEL[s.overall]}</h1><p className="muted small">Updated {fmt(s.updatedAt)}</p></div>
            {s.notice && <div className={`card notice status-${s.notice.level}`} data-testid="status-notice"><strong>{s.notice.level === 'info' ? 'Notice' : s.notice.level === 'outage' ? 'Outage' : 'Degraded service'}:</strong> {s.notice.message}</div>}
            {s.maintenance && <div className="card notice"><strong>Maintenance:</strong> {s.maintenance.message || 'Dashboards are temporarily unavailable. Devices can keep sending data.'}</div>}
            <div className="card">
              <table className="kv status-table" data-testid="status-components"><tbody>
                {s.components.map((c: any) => (
                  <tr key={c.id}>
                    <th>{c.name}</th>
                    <td className={`status-${c.status}`}>{COMP[c.status]}</td>
                    <td className="status-bars" aria-label={`${c.name} over the last 24 hours`}>{c.history.map((h: any) => <span key={h.hour} title={`${fmt(h.hour)}: ${h.up === null ? 'no data' : `${(h.up * 100).toFixed(1)} % up`}`} className={h.up === null ? 'bar none' : h.up >= 0.999 ? 'bar ok' : h.up >= 0.9 ? 'bar warn' : 'bar bad'} />)}</td>
                    <td className="muted small">{c.uptime24h === null ? '—' : `${(c.uptime24h * 100).toFixed(2)} % (24 h)`}</td>
                  </tr>
                ))}
              </tbody></table>
            </div>
            <p className="muted small">{s.note}</p>
          </>
        )}
      </main>
    </div>
  );
}
