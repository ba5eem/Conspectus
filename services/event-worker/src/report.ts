import PDFDocument from 'pdfkit';
import SVGtoPDF from 'svg-to-pdfkit';
import type { Sql } from 'postgres';
import type { AnalyticsResult } from '#shared/analytics.ts';
import { CATEGORICAL, PRINT_THEME, fmtNum, hbars, histogram, lineChart, trackPlot } from '#shared/charts.ts';
import { computeAnalytics, type JobConnection, type RunParams } from './analytics.ts';

/**
 * PDF research report (ADR 0014), rendered by this event's worker from a fresh analytics snapshot,
 * sampled tracks, alerts and annotations. Standard PDF fonts only (no font files); text is mapped
 * to the WinAnsi character set. Stored in the event DB, never on the host.
 */
export interface ReportParams extends RunParams {
  event: { name: string; slug: string; description: string; timezone: string; state: string; startsAt: string; endsAt: string; provisionAt: string };
}

const MAX_TRACK_POINTS = 1500;
/**
 * The movement figure draws at most this many points in total (S27 follow-up): 100 devices × 1500 points made the
 * figure 150k vector points and the worker peaked at 190 of its 256 MiB on a full free-tier event. Per device:
 * min(1500, budget / devices), at least 50.
 */
const FIGURE_POINT_BUDGET = 20_000;
export const trackPointsPerDevice = (devices: number) => Math.max(50, Math.min(MAX_TRACK_POINTS, Math.floor(FIGURE_POINT_BUDGET / Math.max(1, devices))));
const MAX_ALERT_ROWS = 100;
const MAX_FIELDS_IN_REPORT = 6;
const INK = '#0b0b0b';
const MUTED = '#52514e';
const RULE = '#d9d8d4';
const ACCENT = '#0d9488';

/** Maps text onto characters the standard PDF fonts (WinAnsi) can show. */
export function pdfText(s: string): string {
  const map: Record<string, string> = { '≥': '>=', '≤': '<=', '−': '-', '→': '->', '←': '<-', '≈': '~', '≠': '!=', '∞': 'inf', '✓': 'ok', ' ': ' ', ' ': ' ' };
  return s.replace(/[^\x20-\x7e\xa0-\xff–—‘’“”•…€\n]/g, (c) => map[c] ?? '?');
}

function fmtTime(iso: string | null | undefined, tz: string): string {
  if (!iso) return '-';
  try {
    return new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date(iso));
  } catch {
    return new Date(iso).toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
  }
}
const dur = (s: number | null | undefined) => (s === null || s === undefined ? '-' : s < 90 ? `${fmtNum(s, 1)} s` : s < 5400 ? `${fmtNum(s / 60, 1)} min` : `${fmtNum(s / 3600, 1)} h`);
const pct = (v: number | null | undefined) => (v === null || v === undefined ? '-' : `${(v * 100).toFixed(1)} %`);

export async function renderReport(sql: Sql, params: ReportParams, precomputed?: AnalyticsResult): Promise<{ pdf: Buffer; pages: number }> {
  const a: AnalyticsResult = precomputed ?? await computeAnalytics(sql, params);
  const ev = params.event;
  const tz = ev.timezone || 'UTC';
  const T = params.includeTest;

  const extra = await sql.begin('ISOLATION LEVEL REPEATABLE READ READ ONLY', async (tx: any) => {
    await tx.unsafe(`SET LOCAL statement_timeout = '30s'`);
    const [{ n: deviceCount }] = await tx`SELECT count(*)::int AS n FROM devices`;
    const perDevice = trackPointsPerDevice(deviceCount);
    const tracks = await tx`
      WITH pts AS (
        SELECT d.device_key, r.measured_at, r.lat, r.lon,
               row_number() OVER (PARTITION BY r.device_id ORDER BY r.measured_at, r.id) AS rn, count(*) OVER (PARTITION BY r.device_id) AS n
        FROM telemetry_raw r JOIN devices d ON d.id = r.device_id WHERE r.lat IS NOT NULL AND (${T}::boolean OR NOT r.is_test))
      SELECT device_key, n::int AS total, json_agg(json_build_array(lat, lon) ORDER BY measured_at) AS points
      FROM pts WHERE n <= ${perDevice} OR rn = 1 OR rn = n OR rn % ceil(n::numeric / ${perDevice})::int = 0
      GROUP BY device_key, n ORDER BY device_key`;
    const fences = await tx`SELECT name, ST_AsGeoJSON(geom)::json AS g FROM geofences ORDER BY name`;
    const alerts = await tx`
      SELECT a.kind, d.device_key, a.measured_at, a.message FROM alerts a JOIN devices d ON d.id = a.device_id
      WHERE (${T}::boolean OR a.measured_at >= ${new Date(params.windowStart)}) ORDER BY a.measured_at DESC, a.id DESC LIMIT ${MAX_ALERT_ROWS}`;
    const notes = await tx`SELECT n.at, n.text, d.device_key FROM annotations n LEFT JOIN devices d ON d.id = n.device_id ORDER BY n.at LIMIT 300`;
    return { tracks, fences, alerts, notes, perDevice };
  });

  const doc = new PDFDocument({
    size: 'A4', margins: { top: 56, bottom: 60, left: 50, right: 50 }, bufferPages: true,
    info: { Title: pdfText(`${ev.name}: research report`), Subject: `Conspectus event ${ev.slug}`, Creator: 'Conspectus', Producer: 'Conspectus (pdfkit)' },
  });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<void>((r) => doc.on('end', () => r()));

  const left = doc.page.margins.left;
  const width = doc.page.width - left - doc.page.margins.right;
  const bottom = () => doc.page.height - doc.page.margins.bottom;
  const ensure = (h: number) => { if (doc.y + h > bottom()) doc.addPage(); };
  const h1 = (t: string) => { ensure(60); doc.moveDown(0.6).font('Helvetica-Bold').fontSize(16).fillColor(INK).text(pdfText(t), left, doc.y); doc.moveTo(left, doc.y + 3).lineTo(left + width, doc.y + 3).lineWidth(0.8).strokeColor(ACCENT).stroke(); doc.moveDown(0.8); };
  const h2 = (t: string) => { ensure(40); doc.moveDown(0.4).font('Helvetica-Bold').fontSize(11.5).fillColor(INK).text(pdfText(t), left, doc.y); doc.moveDown(0.3); };
  const p = (t: string, o: { muted?: boolean; size?: number } = {}) => { doc.font('Helvetica').fontSize(o.size ?? 9.5).fillColor(o.muted ? MUTED : INK).text(pdfText(t), left, doc.y, { width }); doc.moveDown(0.35); };
  const bullets = (items: string[]) => { for (const it of items) { ensure(24); doc.font('Helvetica').fontSize(8.8).fillColor(INK).text(pdfText(`•  ${it}`), left + 6, doc.y, { width: width - 6 }); doc.moveDown(0.2); } };
  const svg = (s: string, w: number, h: number) => {
    ensure(h + 6);
    SVGtoPDF(doc, s, left, doc.y, { width: w, height: h, assumePt: true, preserveAspectRatio: 'xMinYMin meet', fontCallback: (_f: string, bold: boolean) => (bold ? 'Helvetica-Bold' : 'Helvetica') });
    doc.y += h + 6;
    doc.x = left;
  };
  /** Simple ruled table with right-aligned numeric columns and page breaks with repeated header. */
  const table = (cols: { h: string; w: number; align?: 'left' | 'right' }[], rows: string[][], size = 8) => {
    const total = cols.reduce((s, c) => s + c.w, 0);
    const ws = cols.map((c) => (c.w / total) * width);
    const rowH = size + 6;
    const header = () => {
      let x = left;
      const y = doc.y;
      doc.font('Helvetica-Bold').fontSize(size).fillColor(MUTED);
      cols.forEach((c, i) => { doc.text(pdfText(c.h), x + 2, y, { width: ws[i] - 4, align: c.align ?? 'left', lineBreak: false, ellipsis: true }); x += ws[i]; });
      doc.y = y + rowH;
      doc.moveTo(left, doc.y - 2).lineTo(left + width, doc.y - 2).lineWidth(0.6).strokeColor(RULE).stroke();
    };
    ensure(rowH * 3);
    header();
    for (const r of rows) {
      if (doc.y + rowH > bottom()) { doc.addPage(); header(); }
      let x = left;
      const y = doc.y;
      doc.font('Helvetica').fontSize(size).fillColor(INK);
      r.forEach((cell, i) => { doc.text(pdfText(cell), x + 2, y, { width: ws[i] - 4, align: cols[i].align ?? 'left', lineBreak: false, ellipsis: true }); x += ws[i]; });
      doc.y = y + rowH;
      doc.moveTo(left, doc.y - 2).lineTo(left + width, doc.y - 2).lineWidth(0.3).strokeColor(RULE).stroke();
    }
    doc.x = left;
    doc.moveDown(0.4);
  };

  // ---- Title page ----
  const ended = new Date(ev.endsAt).getTime() <= Date.now() && !['preflight', 'active'].includes(ev.state);
  doc.font('Helvetica-Bold').fontSize(10).fillColor(ACCENT).text('CONSPECTUS RESEARCH REPORT', left, 70);
  doc.moveDown(0.6).font('Helvetica-Bold').fontSize(24).fillColor(INK).text(pdfText(ev.name), { width });
  doc.moveDown(0.2).font('Helvetica').fontSize(11).fillColor(MUTED).text(pdfText(`Event ${ev.slug} · times in ${tz}`));
  if (ev.description) { doc.moveDown(0.8); p(ev.description); }
  doc.moveDown(0.8);
  const status = ended ? 'Final: the event window has ended.' : 'PROVISIONAL: the event is still in progress, so these figures will change.';
  doc.rect(left, doc.y, width, 34).fillColor(ended ? '#ecfdf5' : '#fff7ed').fill();
  doc.fillColor(ended ? '#065f46' : '#9a3412').font('Helvetica-Bold').fontSize(10).text(pdfText(status), left + 10, doc.y + 11, { width: width - 20 });
  doc.y += 24;
  doc.moveDown(1);
  table([{ h: '', w: 1 }, { h: '', w: 2.4 }], [
    ['Preflight starts', fmtTime(ev.provisionAt, tz)],
    ['Event starts', fmtTime(ev.startsAt, tz)],
    ['Event ends', fmtTime(ev.endsAt, tz)],
    ['Analysis window', `${fmtTime(a.window.start, tz)} to ${fmtTime(a.window.end, tz)} (${dur(a.window.seconds)})`],
    ['Data included', T ? 'Preflight test data and event data' : 'Event data only (preflight test data excluded)'],
    ['Generated', fmtTime(a.generatedAt, tz)],
  ], 9);
  h2('At a glance');
  table([{ h: 'Measure', w: 2 }, { h: 'Value', w: 1, align: 'right' }], [
    ['Devices (reporting / registered)', `${a.overview.devicesWithData} / ${a.overview.devices}`],
    ['Telemetry messages', a.overview.messages.toLocaleString('en-US')],
    ['Measured positions', a.overview.positions.toLocaleString('en-US')],
    ['Alerts', String(a.overview.alerts)],
    ['Research annotations', String(a.overview.annotations)],
    ['Rejected payloads (retained)', String(a.overview.rejectedRetained)],
    ['Late (out-of-order) arrivals', String(a.overview.lateArrivals)],
  ], 9);
  p('All statistics in this report are conventional calculations from the stored telemetry. No AI or generative models were used. See "Methodology" for definitions and "Data quality" for limitations.', { muted: true, size: 8.5 });

  // ---- Devices ----
  doc.addPage();
  h1('Devices and availability');
  table([
    { h: 'Device', w: 1.6 }, { h: 'Msgs', w: 0.8, align: 'right' }, { h: 'Median int.', w: 1, align: 'right' }, { h: 'Availability', w: 1, align: 'right' },
    { h: 'Gaps', w: 0.7, align: 'right' }, { h: 'Est. missing', w: 1, align: 'right' }, { h: 'Delay p95', w: 0.9, align: 'right' }, { h: 'Distance', w: 1, align: 'right' },
  ], a.devices.map((d) => [d.deviceId, String(d.messages), dur(d.interval.median), pct(d.availability), String(d.gaps.count), d.estimatedMissing === null ? 'n/a' : String(d.estimatedMissing), dur(d.delay.p95), d.distanceMeters === null ? '-' : d.distanceMeters >= 1000 ? `${fmtNum(d.distanceMeters / 1000)} km` : `${fmtNum(d.distanceMeters, 0)} m`]));
  if (a.groups?.length) {
    h2('Device groups');
    table([{ h: 'Group', w: 1.6 }, { h: 'Devices', w: 0.7, align: 'right' }, { h: 'Messages', w: 0.9, align: 'right' }, { h: 'Mean availability', w: 1.2, align: 'right' }, { h: 'Distance', w: 1, align: 'right' }, { h: 'Outliers', w: 0.8, align: 'right' }],
      a.groups.map((g) => [g.name, String(g.devices.length), String(g.messages), pct(g.meanAvailability), g.distanceMeters === null ? '-' : g.distanceMeters >= 1000 ? `${fmtNum(g.distanceMeters / 1000)} km` : `${fmtNum(g.distanceMeters, 0)} m`, String(g.outliers)]));
    p('A device in several groups counts in each. Group means are weighted by each device\'s sample count.', { muted: true, size: 7.5 });
  }
  h2('Availability by device');
  const avail = a.devices.slice(0, 30);
  svg(hbars({ theme: PRINT_THEME, label: 'Availability', max: 1, width: 520, items: avail.map((d) => ({ label: d.deviceId, value: d.availability ?? 0, display: pct(d.availability) })) }), width, Math.max(avail.length * 20 + 4, 24) * (width / 520));
  if (a.devices.length > 30) p(`Chart shows the first 30 of ${a.devices.length} devices; the table lists all.`, { muted: true, size: 8 });
  const batt = a.devices.filter((d) => d.battery);
  if (batt.length) {
    h2('Battery');
    table([{ h: 'Device', w: 1.6 }, { h: 'First', w: 1, align: 'right' }, { h: 'Last', w: 1, align: 'right' }, { h: 'Minimum', w: 1, align: 'right' }, { h: 'Rate per hour (derived)', w: 1.6, align: 'right' }],
      batt.map((d) => [d.deviceId, fmtNum(d.battery!.first), fmtNum(d.battery!.last), fmtNum(d.battery!.min), d.battery!.ratePerHour === null ? 'n/a' : fmtNum(d.battery!.ratePerHour)]));
  }

  // ---- Geography ----
  doc.addPage();
  h1('Geographic coverage and movement');
  if (!a.spatial) p('No positions were recorded (latitude/longitude not mapped or not reported), so no map or coverage figures are available.');
  else {
    p(`Bounding box: ${a.spatial.bbox[1].toFixed(5)}, ${a.spatial.bbox[0].toFixed(5)} to ${a.spatial.bbox[3].toFixed(5)}, ${a.spatial.bbox[2].toFixed(5)}. Convex-hull area: ${a.spatial.hullAreaKm2 === null ? 'n/a (fewer than 3 positions)' : `${fmtNum(a.spatial.hullAreaKm2, 3)} km²`}.`);
    const fences = extra.fences.map((f: any) => ({ name: f.name, ring: (f.g.coordinates?.[0] ?? []) as [number, number][] }));
    const tracks = extra.tracks.map((t: any) => ({ deviceId: t.device_key, points: t.points as [number, number][] }));
    svg(trackPlot({ theme: PRINT_THEME, label: 'Movement map', width: 520, height: 360, tracks, fences }), width, 360 * (width / 520));
    const sampled = extra.tracks.some((t: any) => t.total > extra.perDevice);
    p(`Measured positions only (no interpolation); open circle = first, filled = last position. No basemap is included.${sampled ? ` Tracks with more than ${extra.perDevice} positions are evenly sampled for drawing.` : ''}${tracks.length > CATEGORICAL.length ? ` Devices beyond the first ${CATEGORICAL.length} are drawn in grey.` : ''}`, { muted: true, size: 8 });
    const moving = a.devices.filter((d) => d.distanceMeters !== null);
    if (moving.length) {
      h2('Distance and speed');
      table([{ h: 'Device', w: 1.6 }, { h: 'Distance', w: 1, align: 'right' }, { h: 'Speed median (derived)', w: 1.4, align: 'right' }, { h: 'Speed p95 (derived)', w: 1.3, align: 'right' }, { h: 'Speed max (derived)', w: 1.3, align: 'right' }],
        moving.map((d) => [d.deviceId, d.distanceMeters! >= 1000 ? `${fmtNum(d.distanceMeters! / 1000)} km` : `${fmtNum(d.distanceMeters!, 0)} m`, d.derivedSpeed?.median == null ? '-' : `${fmtNum(d.derivedSpeed.median)} m/s`, d.derivedSpeed?.p95 == null ? '-' : `${fmtNum(d.derivedSpeed.p95)} m/s`, d.derivedSpeed?.max == null ? '-' : `${fmtNum(d.derivedSpeed.max)} m/s`]));
    }
  }
  h2('Geofence activity');
  if (!a.geofences.length) p('No geofences were defined.', { muted: true });
  else table([{ h: 'Geofence', w: 1.4 }, { h: 'Enters', w: 0.6, align: 'right' }, { h: 'Exits', w: 0.6, align: 'right' }, { h: 'Time inside (by device)', w: 3 }],
    a.geofences.map((g) => [g.name, String(g.enters), String(g.exits), g.timeInside.length ? g.timeInside.map((x) => `${x.deviceId}: ${dur(x.seconds)}`).join(', ') : '-']));

  // ---- Telemetry ----
  const fields = a.schema.numericFields.filter((f) => a.fields[f.name]?.overall.n);
  doc.addPage();
  h1('Telemetry statistics');
  if (!fields.length) p('No numeric telemetry fields with data.', { muted: true });
  else {
    table([{ h: 'Field', w: 1.5 }, { h: 'n', w: 0.7, align: 'right' }, { h: 'min', w: 0.8, align: 'right' }, { h: 'max', w: 0.8, align: 'right' }, { h: 'mean', w: 0.8, align: 'right' }, { h: 'median', w: 0.8, align: 'right' }, { h: 'std dev', w: 0.8, align: 'right' }, { h: 'p05-p95', w: 1.3, align: 'right' }],
      fields.map((f) => { const s = a.fields[f.name].overall; return [`${f.label}${f.unit ? ` (${f.unit})` : ''}`, String(s.n), fmtNum(s.min), fmtNum(s.max), fmtNum(s.mean), fmtNum(s.median), fmtNum(s.stddev), `${fmtNum(s.p05)} - ${fmtNum(s.p95)}`]; }));
    for (const f of fields.slice(0, MAX_FIELDS_IN_REPORT)) {
      const fr = a.fields[f.name];
      h2(`${f.label}${f.unit ? ` (${f.unit})` : ''}${f.semantic ? ` - mapped as ${f.semantic}` : ''}`);
      svg(lineChart({ theme: PRINT_THEME, timeZone: tz, label: `${f.name} trend`, unit: f.unit, width: 520, height: 150, points: fr.trend.map((x) => ({ t: new Date(x.t).getTime(), v: x.mean, n: x.n })) }), width, 150 * (width / 520));
      p(`Mean per time bucket (60 equal buckets; times in ${tz}).`, { muted: true, size: 7.5 });
      svg(histogram({ theme: PRINT_THEME, label: `${f.name} distribution`, unit: f.unit, width: 520, height: 120, bins: fr.histogram }), width, 120 * (width / 520));
      const per = a.devices.filter((d) => d.fields[f.name]);
      if (per.length > 1) table([{ h: 'Device', w: 1.5 }, { h: 'n', w: 0.6, align: 'right' }, { h: 'min', w: 0.8, align: 'right' }, { h: 'max', w: 0.8, align: 'right' }, { h: 'mean', w: 0.8, align: 'right' }, { h: 'median', w: 0.8, align: 'right' }, { h: 'std dev', w: 0.8, align: 'right' }],
        per.map((d) => { const s = d.fields[f.name]; return [d.deviceId, String(s.n), fmtNum(s.min), fmtNum(s.max), fmtNum(s.mean), fmtNum(s.median), fmtNum(s.stddev)]; }), 7.5);
    }
    if (fields.length > MAX_FIELDS_IN_REPORT) p(`Charts are shown for the first ${MAX_FIELDS_IN_REPORT} fields; the summary table covers all ${fields.length}.`, { muted: true, size: 8 });
    if (a.outliers.length) {
      h2(`Outliers (${a.params.outlierMethod === 'zscore' ? `|z| > ${a.params.outlierThreshold}` : `${a.params.outlierThreshold} x IQR`}, per device)`);
      table([{ h: 'Device', w: 1.3 }, { h: 'Field', w: 1 }, { h: 'Measured', w: 1.8 }, { h: 'Value', w: 0.8, align: 'right' }, { h: 'Score', w: 0.7, align: 'right' }],
        a.outliers.slice(0, 25).map((o) => [o.deviceId, o.field, fmtTime(o.measuredAt, tz), fmtNum(o.value), fmtNum(o.score)]), 7.5);
    }
  }

  // ---- Alerts and annotations ----
  doc.addPage();
  h1('Alerts and research annotations');
  p(`${a.alerts.total} alert(s): ${Object.entries(a.alerts.byKind).map(([k, n]) => `${k.replace('_', ' ')} ${n}`).join(', ') || 'none'}.`);
  if (a.alerts.total) {
    svg(lineChart({ theme: PRINT_THEME, timeZone: tz, label: 'Alerts over time', width: 520, height: 120, zeroBased: true, points: a.alerts.timeline.map((x) => ({ t: new Date(x.t).getTime(), v: x.count })) }), width, 120 * (width / 520));
    h2(`Alert history (${extra.alerts.length < a.alerts.total ? `latest ${extra.alerts.length} of ${a.alerts.total}` : 'all'})`);
    table([{ h: 'Measured', w: 1.5 }, { h: 'Device', w: 1 }, { h: 'Kind', w: 0.9 }, { h: 'Message', w: 3 }],
      extra.alerts.map((x: any) => [fmtTime(new Date(x.measured_at).toISOString(), tz), x.device_key, x.kind.replace('_', ' '), x.message]), 7.5);
  }
  h2('Research annotations');
  if (!extra.notes.length) p('No annotations were recorded.', { muted: true });
  else table([{ h: 'Time', w: 1.5 }, { h: 'Device', w: 0.9 }, { h: 'Annotation', w: 4 }], extra.notes.map((n: any) => [fmtTime(new Date(n.at).toISOString(), tz), n.device_key ?? '-', n.text]), 7.5);

  // ---- Data quality and methodology ----
  doc.addPage();
  h1('Data quality');
  const quality: string[] = [];
  const silent = a.devices.filter((d) => d.messages === 0).map((d) => d.deviceId);
  if (silent.length) quality.push(`${silent.length} registered device(s) sent no data in the window: ${silent.slice(0, 15).join(', ')}${silent.length > 15 ? ', ...' : ''}.`);
  for (const d of a.devices.filter((x) => x.gaps.count > 0)) quality.push(`${d.deviceId}: ${d.gaps.count} reporting gap(s), longest ${dur(d.gaps.longestSeconds)}${d.estimatedMissing !== null ? `, about ${d.estimatedMissing} message(s) estimated missing` : ''}.`);
  for (const d of a.devices.filter((x) => x.lossNote && x.messages > 0)) quality.push(`${d.deviceId}: ${d.lossNote}.`);
  for (const d of a.devices.filter((x) => x.delay.delayedOver60s > 0)) quality.push(`${d.deviceId}: ${d.delay.delayedOver60s} message(s) arrived more than 60 s after measurement.`);
  if (a.overview.lateArrivals) quality.push(`${a.overview.lateArrivals} message(s) arrived out of order (stored and analysed by measurement time).`);
  if (a.overview.rejectedRetained) quality.push(`${a.overview.rejectedRetained} rejected payload(s) are retained for diagnostics (bounded store; see the event's Data tab).`);
  if (!ended) quality.push('The event is still in progress: this report is provisional.');
  bullets(quality.length ? quality : ['No data quality issues were detected by the checks described below.']);
  h2('Limitations');
  bullets(a.limitations);
  h1('Methodology');
  bullets(a.methods);
  p(`Outlier detection: ${a.params.outlierMethod === 'zscore' ? 'z-score' : 'interquartile range'}, threshold ${a.params.outlierThreshold}. Analysis schema version ${a.schema.version ?? '-'}. Full machine-readable results are available as analytics.json from the event's Analytics tab.`, { muted: true, size: 8.5 });

  // ---- Footer on every page ----
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    // The footer sits in the bottom margin; lift the margin so pdfkit doesn't start a new page for it.
    const saved = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    const y = doc.page.height - 40;
    doc.font('Helvetica').fontSize(7.5).fillColor(MUTED);
    doc.text(pdfText(`${ev.name} (${ev.slug}) · Conspectus research report · generated ${fmtTime(a.generatedAt, tz)}`), left, y, { width: width - 60, lineBreak: false });
    doc.text(`Page ${i + 1} of ${range.count}`, left + width - 60, y, { width: 60, align: 'right', lineBreak: false });
    doc.page.margins.bottom = saved;
  }
  doc.end();
  await done;
  return { pdf: Buffer.concat(chunks), pages: range.count };
}

/** Claims and renders one pending report. Returns true if one ran. */
export async function runPendingReport(sql: Sql, heavy: JobConnection = (fn) => fn(sql)): Promise<boolean> {
  const [job] = await sql`
    UPDATE reports SET status = 'running', started_at = now()
    WHERE id = (SELECT id FROM reports WHERE status = 'pending' ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED)
    RETURNING id, params`;
  if (!job) return false;
  try {
    const { pdf, pages } = await heavy((db) => renderReport(db, job.params as ReportParams));
    await sql`UPDATE reports SET status = 'done', finished_at = now(), pdf = ${pdf}, bytes = ${pdf.length}, pages = ${pages} WHERE id = ${job.id}`;
  } catch (err) {
    const msg = (err as any)?.code === '57014' ? 'report queries exceeded their time limit' : `report failed: ${(err as Error).message}`.slice(0, 500);
    await sql`UPDATE reports SET status = 'failed', finished_at = now(), error = ${msg} WHERE id = ${job.id}`;
  }
  await sql`DELETE FROM reports WHERE id <= (SELECT max(id) - 5 FROM reports) AND status IN ('done', 'failed')`;
  return true;
}

export async function failInterruptedReports(sql: Sql): Promise<void> {
  await sql`UPDATE reports SET status = 'failed', finished_at = now(), error = 'interrupted by a worker restart; generate again' WHERE status = 'running'`;
}
