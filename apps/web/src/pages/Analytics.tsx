import { useEffect, useState } from 'react';
import { api, errorText } from '../api';
import { CSS_THEME, fmtNum, histogram, hbars, lineChart } from '#shared/charts.ts';
import type { AnalyticsResult } from '#shared/analytics.ts';
import { MapView } from '../MapView';
import { canEdit } from './EventPage';

/** Research analytics (ADR 0013): request a run (computed by the event's worker), show results with methods. */
const pct = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `${(v * 100).toFixed(1)} %`);
const dur = (s: number | null | undefined) => {
  if (s === null || s === undefined) return '—';
  if (s < 90) return `${fmtNum(s, 1)} s`;
  if (s < 5400) return `${fmtNum(s / 60, 1)} min`;
  return `${fmtNum(s / 3600, 1)} h`;
};
const Svg = ({ svg, testId }: { svg: string; testId?: string }) => <div className="chart" data-testid={testId} dangerouslySetInnerHTML={{ __html: svg }} />;

export function AnalyticsTab({ ev }: { ev: any }) {
  const [data, setData] = useState<any>(null);
  const [includeTest, setIncludeTest] = useState(false);
  const [method, setMethod] = useState<'zscore' | 'iqr'>('zscore');
  const [threshold, setThreshold] = useState('');
  const [field, setField] = useState<string>('');
  const [error, setError] = useState('');

  const load = () => api.get(`/api/events/${ev.id}/analytics`).then((d) => { setData(d); setError(''); }, (e) => setError(errorText(e)));
  useEffect(() => { load(); }, [ev.id]);
  useEffect(() => {
    if (!data?.active) return;
    const t = setInterval(load, 1000);
    return () => clearInterval(t);
  }, [data?.active?.id]);

  async function run() {
    try {
      await api.post(`/api/events/${ev.id}/analytics/runs`, { includeTest, outlierMethod: method, ...(threshold ? { outlierThreshold: Number(threshold) } : {}) });
      await load();
    } catch (e) { setError(errorText(e)); }
  }

  const r: AnalyticsResult | null = data?.latest?.result ?? null;
  const fieldsList = r?.schema.numericFields ?? [];
  const f = field && r?.fields[field] ? field : fieldsList[0]?.name ?? '';
  const fmeta = fieldsList.find((x) => x.name === f);

  return (
    <div className="analytics">
      <div className="card controls-row">
        <label className="check small"><input type="checkbox" checked={includeTest} onChange={(e) => setIncludeTest(e.target.checked)} /> Include preflight test data</label>
        <label className="inline small">Outliers
          <select value={method} onChange={(e) => setMethod(e.target.value as any)}><option value="zscore">z-score (per device)</option><option value="iqr">IQR (per device)</option></select>
        </label>
        <label className="inline small">Threshold
          <input className="small-input" type="number" step="0.5" min="0.5" max="10" placeholder={method === 'zscore' ? '3' : '1.5'} value={threshold} onChange={(e) => setThreshold(e.target.value)} />
        </label>
        {canEdit(ev) && <button data-testid="run-analytics" onClick={run} disabled={!!data?.active}>{data?.active ? (data.active.status === 'running' ? 'Computing…' : 'Queued…') : 'Run analysis'}</button>}
        {r && <a className="button ghost" href={`/api/events/${ev.id}/analytics.json`}>Download JSON</a>}
        <span className="muted small right" data-testid="analytics-status">
          {data?.latest ? <>Generated {new Date(data.latest.finishedAt).toLocaleString()}{data.stale && <strong className="warn-text"> · new data since this analysis</strong>}</> : 'Not computed yet'}
        </span>
      </div>
      {error && <p className="error small">{error}</p>}
      {data?.lastFailure && <p className="error small">Last run failed: {data.lastFailure.error}</p>}
      {!r && !data?.active && <p className="card muted">Analytics are computed on demand by this event's own worker, between telemetry batches, so they never slow ingestion. Choose options and press <strong>Run analysis</strong>.</p>}

      {r && (
        <>
          <div className="tiles" data-testid="analytics-overview">
            <div><strong>{r.overview.messages.toLocaleString()}</strong><span>messages</span></div>
            <div><strong>{r.overview.devicesWithData}/{r.overview.devices}</strong><span>devices reporting</span></div>
            <div><strong>{r.overview.positions.toLocaleString()}</strong><span>positions</span></div>
            <div><strong>{r.overview.alerts}</strong><span>alerts</span></div>
            <div><strong>{r.overview.lateArrivals}</strong><span>late arrivals</span></div>
            <div><strong>{r.overview.rejectedRetained}</strong><span>rejected (retained)</span></div>
            <div><strong>{dur(r.window.seconds)}</strong><span>observation window</span></div>
          </div>
          <p className="muted small">Window {new Date(r.window.start).toLocaleString()} – {new Date(r.window.end).toLocaleString()} ({r.window.basis}). Outliers: {r.params.outlierMethod === 'zscore' ? `|z| > ${r.params.outlierThreshold}` : `${r.params.outlierThreshold} × IQR`}.</p>

          <div className="card">
            <h3>Devices</h3>
            <div className="table-scroll"><table className="kv data-table small" data-testid="analytics-devices">
              <thead><tr><th>Device</th><th>Messages</th><th>Median interval</th><th>Availability</th><th>Gaps</th><th>Est. missing</th><th>Delay median / p95</th><th>Distance</th><th>Speed median (derived)</th><th>Battery rate</th><th>Outliers</th></tr></thead>
              <tbody>{r.devices.map((d) => (
                <tr key={d.deviceId}>
                  <th>{d.deviceId}</th><td>{d.messages}</td><td>{dur(d.interval.median)}</td><td>{pct(d.availability)}</td>
                  <td>{d.gaps.count ? `${d.gaps.count} (longest ${dur(d.gaps.longestSeconds)})` : '0'}</td>
                  <td title={d.lossNote ?? ''}>{d.estimatedMissing ?? <span className="muted">n/a</span>}</td>
                  <td>{dur(d.delay.median)} / {dur(d.delay.p95)}</td>
                  <td>{d.distanceMeters === null ? '—' : d.distanceMeters >= 1000 ? `${fmtNum(d.distanceMeters / 1000)} km` : `${fmtNum(d.distanceMeters, 0)} m`}</td>
                  <td>{d.derivedSpeed?.median === null || d.derivedSpeed === null ? '—' : `${fmtNum(d.derivedSpeed.median)} m/s`}</td>
                  <td>{d.battery?.ratePerHour === null || !d.battery ? '—' : `${fmtNum(d.battery.ratePerHour)} /h`}</td>
                  <td>{d.outliers}</td>
                </tr>
              ))}</tbody>
            </table></div>
            <h4>Availability</h4>
            <Svg testId="availability-chart" svg={hbars({ theme: CSS_THEME, label: 'Availability by device', max: 1, items: r.devices.map((d) => ({ label: d.deviceId, value: d.availability ?? 0, display: pct(d.availability) })) })} />
          </div>

          {(r.groups?.length ?? 0) > 0 && (
            <div className="card">
              <h3>Groups</h3>
              <div className="table-scroll"><table className="kv data-table small" data-testid="analytics-groups">
                <thead><tr><th>Group</th><th>Devices</th><th>Messages</th><th>Mean availability</th><th>Distance</th><th>Outliers</th>{fieldsList.slice(0, 4).map((f) => <th key={f.name}>{f.label} (mean)</th>)}</tr></thead>
                <tbody>{r.groups!.map((g) => (
                  <tr key={g.id}><th><span className="swatch" style={{ background: g.color }} /> {g.name}</th><td>{g.devices.length}</td><td>{g.messages}</td><td>{pct(g.meanAvailability)}</td>
                    <td>{g.distanceMeters === null ? '—' : g.distanceMeters >= 1000 ? `${fmtNum(g.distanceMeters / 1000)} km` : `${fmtNum(g.distanceMeters, 0)} m`}</td><td>{g.outliers}</td>
                    {fieldsList.slice(0, 4).map((f) => <td key={f.name}>{fmtNum(g.fieldMeans[f.name])}</td>)}</tr>
                ))}</tbody>
              </table></div>
            </div>
          )}

          {fieldsList.length > 0 && (
            <div className="card">
              <div className="row"><h3>Telemetry fields</h3>
                <label className="inline small right">Field
                  <select value={f} onChange={(e) => setField(e.target.value)} data-testid="field-select">{fieldsList.map((x) => <option key={x.name} value={x.name}>{x.label}{x.semantic ? ` (${x.semantic})` : ''}</option>)}</select>
                </label>
              </div>
              {f && r.fields[f] && (
                <>
                  <div className="table-scroll"><table className="kv data-table small" data-testid="field-stats">
                    <thead><tr><th></th><th>n</th><th>min</th><th>max</th><th>mean</th><th>median</th><th>std dev</th><th>p05</th><th>p95</th></tr></thead>
                    <tbody>
                      {[['All devices', r.fields[f].overall] as const, ...r.devices.filter((d) => d.fields[f]).map((d) => [d.deviceId, d.fields[f]] as const)].map(([name, s]) => (
                        <tr key={name}><th>{name}</th><td>{s.n}</td><td>{fmtNum(s.min)}</td><td>{fmtNum(s.max)}</td><td>{fmtNum(s.mean)}</td><td>{fmtNum(s.median)}</td><td>{fmtNum(s.stddev)}</td><td>{fmtNum(s.p05)}</td><td>{fmtNum(s.p95)}</td></tr>
                      ))}
                    </tbody>
                  </table></div>
                  <div className="grid-2">
                    <div><h4>Trend (mean per time bucket{fmeta?.unit ? `, ${fmeta.unit}` : ''})</h4><Svg testId="trend-chart" svg={lineChart({ theme: CSS_THEME, label: `${f} trend`, unit: fmeta?.unit, points: r.fields[f].trend.map((p) => ({ t: new Date(p.t).getTime(), v: p.mean, n: p.n })) })} /></div>
                    <div><h4>Distribution</h4><Svg testId="histogram-chart" svg={histogram({ theme: CSS_THEME, label: `${f} distribution`, unit: fmeta?.unit, bins: r.fields[f].histogram })} /></div>
                  </div>
                </>
              )}
            </div>
          )}

          <div className="grid-2">
            <div className="card">
              <h3>Alerts</h3>
              <p className="small muted">{r.alerts.total} total · {Object.entries(r.alerts.byKind).map(([k, n]) => `${k.replace('_', ' ')}: ${n}`).join(' · ') || 'none'}</p>
              <h4>By source</h4>
              <Svg svg={hbars({ theme: CSS_THEME, label: 'Alerts by source', items: r.alerts.bySource.slice(0, 10).map((x) => ({ label: x.source, value: x.count })) })} />
              <h4>Over time</h4>
              <Svg svg={lineChart({ theme: CSS_THEME, label: 'Alerts over time', height: 140, zeroBased: true, emptyText: 'No alerts in the window', points: r.alerts.timeline.map((x) => ({ t: new Date(x.t).getTime(), v: x.count })) })} />
            </div>
            <div className="card">
              <h3>Geofences</h3>
              {r.geofences.length === 0 ? <p className="muted small">No geofences defined.</p> : (
                <table className="kv data-table small"><thead><tr><th>Geofence</th><th>Enters</th><th>Exits</th><th>Time inside</th></tr></thead>
                  <tbody>{r.geofences.map((g) => <tr key={g.name}><th>{g.name}</th><td>{g.enters}</td><td>{g.exits}</td><td>{g.timeInside.length ? g.timeInside.map((x) => `${x.deviceId}: ${dur(x.seconds)}`).join(', ') : '—'}</td></tr>)}</tbody>
                </table>
              )}
              <h3>Spatial coverage</h3>
              {!r.spatial ? <p className="muted small">No positions (latitude/longitude not mapped or not reported).</p> : (
                <>
                  <p className="small">Convex-hull area {r.spatial.hullAreaKm2 === null ? '—' : `${fmtNum(r.spatial.hullAreaKm2, 3)} km²`} · {r.spatial.cells.length} occupied grid cells</p>
                  <div className="map-wrap small-map"><MapView center={{ lat: (r.spatial.bbox[1] + r.spatial.bbox[3]) / 2, lon: (r.spatial.bbox[0] + r.spatial.bbox[2]) / 2, zoom: ev.mapCenter.zoom }}
                    fitBounds={r.spatial.bbox} heat={r.spatial.cells} devices={[]} geofences={[]} selected={null} onSelect={() => {}} drawing={false} draft={[]} onDraftPoint={() => {}} /></div>
                  <p className="muted small">Heat shows where messages were sent from (counts per cell), not time spent.</p>
                </>
              )}
            </div>
          </div>

          {r.outliers.length > 0 && (
            <div className="card">
              <h3>Outliers <span className="muted small">(top {r.outliers.length})</span></h3>
              <div className="table-scroll"><table className="kv data-table small" data-testid="outliers"><thead><tr><th>Device</th><th>Field</th><th>Measured</th><th>Value</th><th>Score</th><th>Message</th></tr></thead>
                <tbody>{r.outliers.map((o) => <tr key={`${o.deviceId}-${o.field}-${o.messageId}`}><th>{o.deviceId}</th><td>{o.field}</td><td>{new Date(o.measuredAt).toLocaleString()}</td><td>{fmtNum(o.value)}</td><td>{fmtNum(o.score)}</td><td><code>{o.messageId}</code></td></tr>)}</tbody>
              </table></div>
            </div>
          )}

          <div className="grid-2">
            <div className="card"><h3>Methods</h3><ul className="small methods">{r.methods.map((m) => <li key={m}>{m}</li>)}</ul></div>
            <div className="card notice"><h3>Limitations and data quality</h3><ul className="small methods" data-testid="limitations">{r.limitations.map((m) => <li key={m}>{m}</li>)}
              {r.devices.filter((d) => d.lossNote && d.messages > 0).map((d) => <li key={d.deviceId}>{d.deviceId}: {d.lossNote}.</li>)}</ul>
              <p className="muted small">No AI or generative models are used; all figures are conventional statistics computed from your stored data.</p></div>
          </div>
        </>
      )}
    </div>
  );
}
