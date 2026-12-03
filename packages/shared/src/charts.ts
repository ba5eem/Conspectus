/**
 * Dependency-free SVG chart builders (ADR 0013), shared by the web app (inline SVG) and the PDF
 * report (S7). Thin marks, recessive grid, one axis, native <title> tooltips per mark.
 * Colours come from a theme so the web can pass CSS variables and the PDF plain hex.
 */
export interface ChartTheme { text: string; muted: string; grid: string; series: string; accent2: string; danger: string; surface: string }

/** Plain hex (light), for PDF. Series = categorical slot 1 of the validated reference palette. */
export const PRINT_THEME: ChartTheme = { text: '#0b0b0b', muted: '#52514e', grid: '#e3e2de', series: '#2a78d6', accent2: '#eb6834', danger: '#e34948', surface: '#ffffff' };
/** CSS variables defined in the web stylesheet (light and dark). */
export const CSS_THEME: ChartTheme = { text: 'var(--text)', muted: 'var(--muted)', grid: 'var(--border)', series: 'var(--viz-1)', accent2: 'var(--viz-2)', danger: 'var(--viz-alert)', surface: 'var(--panel)' };

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const r2 = (n: number) => Math.round(n * 100) / 100;

/** min/max without argument spreading (a spread of 150k track points overflows the call stack, S27 follow-up). */
function lo(xs: Iterable<number>, init = Infinity): number { let m = init; for (const x of xs) if (x < m) m = x; return m; }
function hi(xs: Iterable<number>, init = -Infinity): number { let m = init; for (const x of xs) if (x > m) m = x; return m; }

export function fmtNum(v: number | null | undefined, digits = 2): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  const a = Math.abs(v);
  if (a !== 0 && (a >= 1e6 || a < 1e-3)) return v.toExponential(2);
  return Number(v.toFixed(a >= 100 ? 0 : digits)).toLocaleString('en-US');
}

/** "Nice" axis ticks covering [lo, hi]. */
export function niceTicks(lo: number, hi: number, count = 4): number[] {
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return [0];
  if (hi === lo) { const d = Math.abs(lo) || 1; lo -= d / 2; hi += d / 2; }
  const raw = (hi - lo) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag;
  const start = Math.floor(lo / step) * step;
  const out: number[] = [];
  for (let v = start; v <= hi + step * 0.5 && out.length < 12; v += step) out.push(Number(v.toPrecision(12)));
  return out;
}

function frame(w: number, h: number, body: string, label: string, th: ChartTheme): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${esc(label)}" font-family="Inter, Helvetica, Arial, sans-serif" font-size="11" fill="${th.text}">${body}</svg>`;
}

const timeLabel = (ms: number, span: number, timeZone?: string) => {
  const opts: Intl.DateTimeFormatOptions = span > 2 * 86400_000 ? { month: '2-digit', day: '2-digit' }
    : span > 3 * 3600_000 ? { hour: '2-digit', minute: '2-digit', hour12: false } : { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false };
  try { return new Intl.DateTimeFormat('en-GB', { ...opts, timeZone }).format(new Date(ms)); } catch { return new Date(ms).toISOString().slice(11, 19); }
};

/** Single-series line over time (e.g. mean per time bucket). */
export function lineChart(o: { points: { t: number; v: number; n?: number }[]; unit?: string | null; label: string; width?: number; height?: number; theme?: ChartTheme; zeroBased?: boolean; emptyText?: string; /** IANA zone for axis labels (default: viewer's). */ timeZone?: string }): string {
  const th = o.theme ?? PRINT_THEME;
  const w = o.width ?? 520;
  const h = o.height ?? 180;
  const m = { l: 48, r: 12, t: 10, b: 24 };
  if (o.points.length === 0 || (o.emptyText && o.points.every((p) => p.v === 0))) return frame(w, h, `<text x="${w / 2}" y="${h / 2}" text-anchor="middle" fill="${th.muted}">${esc(o.emptyText ?? 'No data')}</text>`, o.label, th);
  const ts = o.points.map((p) => p.t);
  const vs = o.points.map((p) => p.v);
  const t0 = lo(ts);
  const t1 = hi(ts) === t0 ? t0 + 1 : hi(ts);
  const yt = niceTicks(o.zeroBased ? lo(vs, 0) : lo(vs), hi(vs, o.zeroBased ? 1 : -Infinity));
  const y0 = yt[0];
  const y1 = yt[yt.length - 1] === y0 ? y0 + 1 : yt[yt.length - 1];
  const X = (t: number) => m.l + ((t - t0) / (t1 - t0)) * (w - m.l - m.r);
  const Y = (v: number) => h - m.b - ((v - y0) / (y1 - y0)) * (h - m.t - m.b);
  let s = '';
  for (const v of yt) s += `<line x1="${m.l}" x2="${w - m.r}" y1="${r2(Y(v))}" y2="${r2(Y(v))}" stroke="${th.grid}" stroke-width="1"/><text x="${m.l - 6}" y="${r2(Y(v)) + 4}" text-anchor="end" fill="${th.muted}">${esc(fmtNum(v))}</text>`;
  for (let i = 0; i <= 3; i++) { const t = t0 + ((t1 - t0) * i) / 3; s += `<text x="${r2(X(t))}" y="${h - 6}" text-anchor="${i === 0 ? 'start' : i === 3 ? 'end' : 'middle'}" fill="${th.muted}">${esc(timeLabel(t, t1 - t0, o.timeZone))}</text>`; }
  s += `<path d="${o.points.map((p, i) => `${i ? 'L' : 'M'}${r2(X(p.t))},${r2(Y(p.v))}`).join('')}" fill="none" stroke="${th.series}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
  const step = Math.max(1, Math.floor((w - m.l - m.r) / Math.max(o.points.length, 1)));
  for (const p of o.points) {
    s += `<g><circle cx="${r2(X(p.t))}" cy="${r2(Y(p.v))}" r="${o.points.length <= 30 ? 3 : 0}" fill="${th.series}"/><rect x="${r2(X(p.t) - step / 2)}" y="${m.t}" width="${step}" height="${h - m.t - m.b}" fill="transparent"><title>${esc(`${new Date(p.t).toISOString().replace('T', ' ').slice(0, 19)} UTC: ${fmtNum(p.v)}${o.unit ? ` ${o.unit}` : ''}${p.n !== undefined ? ` (n=${p.n})` : ''}`)}</title></rect></g>`;
  }
  return frame(w, h, s, o.label, th);
}

/** Histogram of equal-width bins. */
export function histogram(o: { bins: { from: number; to: number; count: number }[]; unit?: string | null; label: string; width?: number; height?: number; theme?: ChartTheme }): string {
  const th = o.theme ?? PRINT_THEME;
  const w = o.width ?? 520;
  const h = o.height ?? 160;
  const m = { l: 40, r: 12, t: 10, b: 24 };
  if (!o.bins.length) return frame(w, h, `<text x="${w / 2}" y="${h / 2}" text-anchor="middle" fill="${th.muted}">No data</text>`, o.label, th);
  const max = hi(o.bins.map((b) => b.count), 1);
  const yt = niceTicks(0, max).filter((v) => Number.isInteger(v));
  const top = Math.max(yt[yt.length - 1], 1);
  const bw = (w - m.l - m.r) / o.bins.length;
  const Y = (v: number) => h - m.b - (v / top) * (h - m.t - m.b);
  let s = '';
  for (const v of yt) s += `<line x1="${m.l}" x2="${w - m.r}" y1="${r2(Y(v))}" y2="${r2(Y(v))}" stroke="${th.grid}"/><text x="${m.l - 6}" y="${r2(Y(v)) + 4}" text-anchor="end" fill="${th.muted}">${v}</text>`;
  o.bins.forEach((b, i) => {
    const x = m.l + i * bw + 1;
    const bh = Y(0) - Y(b.count);
    if (b.count > 0) s += `<rect x="${r2(x)}" y="${r2(Y(b.count))}" width="${r2(Math.max(bw - 2, 1))}" height="${r2(bh)}" rx="${Math.min(3, bw / 4)}" fill="${th.series}"><title>${esc(`${fmtNum(b.from)}–${fmtNum(b.to)}${o.unit ? ` ${o.unit}` : ''}: ${b.count}`)}</title></rect>`;
  });
  s += `<text x="${m.l}" y="${h - 6}" fill="${th.muted}">${esc(fmtNum(o.bins[0].from))}</text><text x="${w - m.r}" y="${h - 6}" text-anchor="end" fill="${th.muted}">${esc(fmtNum(o.bins[o.bins.length - 1].to))}${o.unit ? ` ${esc(o.unit)}` : ''}</text>`;
  return frame(w, h, s, o.label, th);
}

/** Horizontal bars for a single measure across categories (devices, alert sources). */
export function hbars(o: { items: { label: string; value: number; display?: string }[]; max?: number; label: string; width?: number; theme?: ChartTheme; color?: string }): string {
  const th = o.theme ?? PRINT_THEME;
  const w = o.width ?? 520;
  const row = 20;
  const lw = 120;
  const vw = 70;
  const h = Math.max(o.items.length * row + 4, 24);
  if (!o.items.length) return frame(w, 24, `<text x="0" y="16" fill="${th.muted}">None</text>`, o.label, th);
  const max = o.max ?? hi(o.items.map((i) => i.value), 1);
  let s = '';
  o.items.forEach((it, i) => {
    const y = i * row + 2;
    const bw = max > 0 ? ((w - lw - vw) * Math.max(it.value, 0)) / max : 0;
    const name = it.label.length > 18 ? `${it.label.slice(0, 17)}…` : it.label;
    s += `<text x="${lw - 8}" y="${y + 13}" text-anchor="end">${esc(name)}</text>`;
    s += `<rect x="${lw}" y="${y + 3}" width="${r2(w - lw - vw)}" height="${row - 8}" rx="3" fill="${th.grid}" opacity="0.5"/>`;
    if (bw > 0) s += `<rect x="${lw}" y="${y + 3}" width="${r2(Math.max(bw, 2))}" height="${row - 8}" rx="3" fill="${o.color ?? th.series}"><title>${esc(`${it.label}: ${it.display ?? fmtNum(it.value)}`)}</title></rect>`;
    s += `<text x="${w - vw + 6}" y="${y + 13}" fill="${th.muted}">${esc(it.display ?? fmtNum(it.value))}</text>`;
  });
  return frame(w, h, s, o.label, th);
}

/** Categorical slots of the validated reference palette (light), in fixed order. */
export const CATEGORICAL = ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#008300', '#6250d6', '#e34948'];
export const OTHER_GREY = '#9a9893';

/**
 * Movement map without a basemap: equirectangular projection (x scaled by cos(lat)) of measured
 * tracks, geofence outlines, start (○) / end (●) markers, a lat/lon grid and a scale bar.
 * Devices beyond the 8 categorical slots are drawn grey and grouped as "Other" in the legend.
 */
export function trackPlot(o: {
  tracks: { deviceId: string; points: [number, number][] }[]; // [lat, lon]
  fences?: { name: string; ring: [number, number][] }[]; // [lon, lat]
  label: string; width?: number; height?: number; theme?: ChartTheme;
}): string {
  const th = o.theme ?? PRINT_THEME;
  const w = o.width ?? 520;
  const h = o.height ?? 340;
  const pad = 28;
  const all: [number, number][] = [...o.tracks.flatMap((t) => t.points), ...(o.fences ?? []).flatMap((f) => f.ring.map(([lon, lat]) => [lat, lon] as [number, number]))];
  if (!all.length) return frame(w, 60, `<text x="0" y="20" fill="${th.muted}">No positions recorded.</text>`, o.label, th);
  let s0 = lo(all.map((p) => p[0])), n0 = hi(all.map((p) => p[0]));
  let w0 = lo(all.map((p) => p[1])), e0 = hi(all.map((p) => p[1]));
  const k = Math.cos((((s0 + n0) / 2) * Math.PI) / 180) || 1;
  const minSpan = 0.001;
  if (n0 - s0 < minSpan) { const c = (n0 + s0) / 2; s0 = c - minSpan / 2; n0 = c + minSpan / 2; }
  if ((e0 - w0) * k < minSpan) { const c = (e0 + w0) / 2; w0 = c - minSpan / (2 * k); e0 = c + minSpan / (2 * k); }
  const legendH = 18;
  const pw = w - 2 * pad;
  const ph = h - 2 * pad - legendH;
  const scale = Math.min(pw / ((e0 - w0) * k), ph / (n0 - s0));
  const ox = pad + (pw - (e0 - w0) * k * scale) / 2;
  const oy = pad + (ph - (n0 - s0) * scale) / 2;
  const X = (lon: number) => ox + (lon - w0) * k * scale;
  const Y = (lat: number) => oy + (n0 - lat) * scale;
  let s = `<rect x="${pad}" y="${pad}" width="${pw}" height="${ph}" fill="${th.surface}" stroke="${th.grid}"/>`;
  for (const v of niceTicks(s0, n0, 4)) if (v >= s0 && v <= n0) s += `<line x1="${pad}" x2="${pad + pw}" y1="${r2(Y(v))}" y2="${r2(Y(v))}" stroke="${th.grid}" stroke-dasharray="2 3"/><text x="${pad - 3}" y="${r2(Y(v)) + 3}" text-anchor="end" font-size="8" fill="${th.muted}">${v.toFixed(4)}</text>`;
  for (const v of niceTicks(w0, e0, 4)) if (v >= w0 && v <= e0) s += `<line y1="${pad}" y2="${pad + ph}" x1="${r2(X(v))}" x2="${r2(X(v))}" stroke="${th.grid}" stroke-dasharray="2 3"/><text x="${r2(X(v))}" y="${pad + ph + 10}" text-anchor="middle" font-size="8" fill="${th.muted}">${v.toFixed(4)}</text>`;
  for (const f of o.fences ?? []) {
    s += `<path d="${f.ring.map(([lon, lat], i) => `${i ? 'L' : 'M'}${r2(X(lon))},${r2(Y(lat))}`).join('')}Z" fill="${th.accent2}" fill-opacity="0.08" stroke="${th.accent2}" stroke-width="1.2" stroke-dasharray="4 2"/>`;
    const c = f.ring[0];
    s += `<text x="${r2(X(c[0])) + 3}" y="${r2(Y(c[1])) - 3}" font-size="8" fill="${th.muted}">${esc(f.name)}</text>`;
  }
  o.tracks.forEach((t, i) => {
    const col = i < CATEGORICAL.length ? CATEGORICAL[i] : OTHER_GREY;
    if (t.points.length > 1) s += `<path d="${t.points.map(([lat, lon], j) => `${j ? 'L' : 'M'}${r2(X(lon))},${r2(Y(lat))}`).join('')}" fill="none" stroke="${col}" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/>`;
    const a = t.points[0];
    const b = t.points[t.points.length - 1];
    if (a) s += `<circle cx="${r2(X(a[1]))}" cy="${r2(Y(a[0]))}" r="3" fill="${th.surface}" stroke="${col}" stroke-width="1.5"/>`;
    if (b) s += `<circle cx="${r2(X(b[1]))}" cy="${r2(Y(b[0]))}" r="3.2" fill="${col}" stroke="${th.surface}" stroke-width="1"/>`;
  });
  // Scale bar (metres per pixel along x).
  const mPerPx = 111_320 / scale;
  const target = mPerPx * pw * 0.25;
  const nice = [1, 2, 5].flatMap((m) => [m, m * 10, m * 100, m * 1000, m * 10000, m * 100000]).sort((a, b) => a - b).filter((v) => v <= target).pop() ?? 1;
  const bar = nice / mPerPx;
  s += `<line x1="${pad + 8}" x2="${r2(pad + 8 + bar)}" y1="${pad + ph - 10}" y2="${pad + ph - 10}" stroke="${th.text}" stroke-width="2"/><text x="${pad + 8}" y="${pad + ph - 14}" font-size="8">${nice >= 1000 ? `${nice / 1000} km` : `${nice} m`}</text>`;
  const nx = pad + pw - 14;
  s += `<path d="M${nx},${pad + 6} l4,9 l-4,-2.5 l-4,2.5 Z" fill="${th.text}"/><text x="${nx}" y="${pad + 25}" text-anchor="middle" font-size="9" font-weight="bold">N</text>`;
  // Legend: always present (identity never by colour alone).
  let lx = pad;
  const ly = h - 6;
  o.tracks.slice(0, CATEGORICAL.length).forEach((t, i) => {
    const name = t.deviceId.length > 14 ? `${t.deviceId.slice(0, 13)}…` : t.deviceId;
    s += `<rect x="${lx}" y="${ly - 7}" width="10" height="3" fill="${CATEGORICAL[i]}"/><text x="${lx + 13}" y="${ly - 3}" font-size="8">${esc(name)}</text>`;
    lx += 20 + name.length * 4.6;
  });
  if (o.tracks.length > CATEGORICAL.length) s += `<rect x="${lx}" y="${ly - 7}" width="10" height="3" fill="${OTHER_GREY}"/><text x="${lx + 13}" y="${ly - 3}" font-size="8">Other (${o.tracks.length - CATEGORICAL.length})</text>`;
  return frame(w, h, s, o.label, th);
}
