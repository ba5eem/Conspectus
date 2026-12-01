import { useEffect, useState } from 'react';
import { api, errorText } from '../api';

/** PDF research reports (ADR 0014): generate (rendered by the event's worker), preview, download. */
export function ReportsTab({ ev }: { ev: any }) {
  const [reports, setReports] = useState<any[]>([]);
  const [includeTest, setIncludeTest] = useState(false);
  const [error, setError] = useState('');
  const load = () => api.get(`/api/events/${ev.id}/reports`).then((r) => { setReports(r.reports); setError(''); }, (e) => setError(errorText(e)));
  const busy = reports.some((r) => r.status === 'pending' || r.status === 'running');
  useEffect(() => { load(); }, [ev.id]);
  useEffect(() => { if (!busy) return; const t = setInterval(load, 1000); return () => clearInterval(t); }, [busy]);

  async function generate() {
    try { await api.post(`/api/events/${ev.id}/reports`, { includeTest }); await load(); } catch (e) { setError(errorText(e)); }
  }
  const live = ['preflight', 'active'].includes(ev.state);
  return (
    <div className="grid-2">
      <div className="card">
        <h3>Research report (PDF)</h3>
        <p className="small">A publication-friendly report: event overview and duration, device summaries and availability, a movement map with geofences, telemetry charts and statistics, geofence activity, alert history, annotations, data-quality observations and the methodology behind every figure.</p>
        {live && <p className="small notice-inline">The event is still running, so the report will be marked <strong>provisional</strong>.</p>}
        <label className="check small"><input type="checkbox" checked={includeTest} onChange={(e) => setIncludeTest(e.target.checked)} /> Include preflight test data</label>
        <p><button data-testid="generate-report" onClick={generate} disabled={busy}>{busy ? 'Generating…' : 'Generate report'}</button></p>
        <p className="muted small">Rendered by this event's own worker and stored with the event's data; deleted when the event is destroyed. The latest 5 are kept.</p>
        {error && <p className="error small">{error}</p>}
      </div>
      <div className="card">
        <h3>Generated reports</h3>
        <ul className="recent" data-testid="reports">
          {reports.map((r) => (
            <li key={r.id} className="small report-row">
              <span>#{r.id} · {new Date(r.requestedAt).toLocaleString()}{r.includeTest ? ' · incl. test data' : ''}</span>
              {r.status === 'done' ? (
                <span className="right">{r.pages} pages · {(r.bytes / 1024).toFixed(0)} KB ·{' '}
                  <a href={`/api/events/${ev.id}/reports/${r.id}.pdf`} target="_blank" rel="noopener">Preview</a> ·{' '}
                  <a href={`/api/events/${ev.id}/reports/${r.id}.pdf?download=1`}>Download</a></span>
              ) : r.status === 'failed' ? <span className="error right">{r.error}</span> : <span className="muted right">{r.status}…</span>}
            </li>
          ))}
          {reports.length === 0 && <li className="muted small">No reports yet.</li>}
        </ul>
      </div>
    </div>
  );
}
