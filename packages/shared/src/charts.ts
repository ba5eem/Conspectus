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

const timeLabel = (ms: number, span: number) => {
  const d = new Date(ms);
  return span > 2 * 86400_000 ? d.toISOString().slice(5, 10) : d.toISOString().slice(11, span > 3 * 3600_000 ? 16 : 19);
};

/** Single-series line over time (e.g. mean per time bucket). */
export function lineChart(o: { points: { t: number; v: number; n?: number }[]; unit?: string | null; label: string; width?: number; height?: number; theme?: ChartTheme; zeroBased?: boolean; emptyText?: string }): string {
  const th = o.theme ?? PRINT_THEME;
  const w = o.width ?? 520;
  const h = o.height ?? 180;
  const m = { l: 48, r: 12, t: 10, b: 24 };
  if (o.points.length === 0 || (o.emptyText && o.points.every((p) => p.v === 0))) return frame(w, h, `<text x="${w / 2}" y="${h / 2}" text-anchor="middle" fill="${th.muted}">${esc(o.emptyText ?? 'No data')}</text>`, o.label, th);
  const ts = o.points.map((p) => p.t);
  const vs = o.points.map((p) => p.v);
  const t0 = Math.min(...ts);
  const t1 = Math.max(...ts) === t0 ? t0 + 1 : Math.max(...ts);
  const yt = niceTicks(o.zeroBased ? Math.min(0, ...vs) : Math.min(...vs), Math.max(...vs, o.zeroBased ? 1 : -Infinity));
  const y0 = yt[0];
  const y1 = yt[yt.length - 1] === y0 ? y0 + 1 : yt[yt.length - 1];
  const X = (t: number) => m.l + ((t - t0) / (t1 - t0)) * (w - m.l - m.r);
  const Y = (v: number) => h - m.b - ((v - y0) / (y1 - y0)) * (h - m.t - m.b);
  let s = '';
  for (const v of yt) s += `<line x1="${m.l}" x2="${w - m.r}" y1="${r2(Y(v))}" y2="${r2(Y(v))}" stroke="${th.grid}" stroke-width="1"/><text x="${m.l - 6}" y="${r2(Y(v)) + 4}" text-anchor="end" fill="${th.muted}">${esc(fmtNum(v))}</text>`;
  for (let i = 0; i <= 3; i++) { const t = t0 + ((t1 - t0) * i) / 3; s += `<text x="${r2(X(t))}" y="${h - 6}" text-anchor="${i === 0 ? 'start' : i === 3 ? 'end' : 'middle'}" fill="${th.muted}">${esc(timeLabel(t, t1 - t0))}</text>`; }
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
  const max = Math.max(...o.bins.map((b) => b.count), 1);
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
  const max = o.max ?? Math.max(...o.items.map((i) => i.value), 1);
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
