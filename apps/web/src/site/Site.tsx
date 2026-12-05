import { useEffect, type ReactNode } from 'react';
import { navigate } from '../api';
import { Logo } from '../Logo';
import { ThemeToggle } from '../theme';
import { SITE_PAGES, iosAppUrl } from '#shared/site.ts';

/**
 * Public website layout (S32): the landing page's header and a footer organised into Product, Developers,
 * Company and Legal. The primary navigation is for researchers; engineering and portfolio pages live in the
 * footer.
 */
export const REPO = 'https://github.com/ba5eem/Conspectus';
export const GITHUB = 'https://github.com/ba5eem';
export const LINKEDIN = 'https://www.linkedin.com/in/bmissaghi/';
export const PORTFOLIO = 'https://baseem.dev';
export const CYCLEBYTE = 'https://cyclebyte.dev';

/** Internal link that navigates without a reload. */
export function A({ to, children, className, ...rest }: { to: string; children: ReactNode; className?: string; 'aria-current'?: 'page' }) {
  const external = /^https?:/.test(to);
  if (external) return <a href={to} className={className} rel="noreferrer" {...rest}>{children}</a>;
  return <a href={to} className={className} {...rest} onClick={(e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || to.includes('#')) return;
    e.preventDefault(); navigate(to); window.scrollTo(0, 0);
  }}>{children}</a>;
}

/** Title, description and canonical URL for client-side navigation (the server sets them on first load). */
export function usePageMeta(path: string) {
  useEffect(() => {
    const known = SITE_PAGES.find((x) => x.path === path);
    const p = known ?? { ...SITE_PAGES[0], title: 'Conspectus' };
    document.title = p.title;
    document.querySelector('meta[name="description"]')?.setAttribute('content', p.description);
    document.querySelector('meta[property="og:title"]')?.setAttribute('content', p.title);
    document.querySelector('meta[property="og:description"]')?.setAttribute('content', p.description);
    let c = document.querySelector('link[rel="canonical"]');
    if (!c) { c = document.createElement('link'); c.setAttribute('rel', 'canonical'); document.head.appendChild(c); }
    if (known) c.setAttribute('href', location.origin + path); else c.remove();
  }, [path]);
}

const NAV: [string, string][] = [['/use-cases', 'Use cases'], ['/free', 'Free'], ['/docs', 'Docs'], ['/demo', 'Demo'], ['/about', 'About']];

export function SiteHeader({ current, signedIn = false }: { current?: string; signedIn?: boolean }) {
  return (
    <header className="lp-nav">
      <A to="/" className="brand"><Logo size={26} /> <span className="brand-word">Conspectus</span></A>
      <nav aria-label="Main">
        {NAV.map(([to, label]) => <A key={to} to={to} aria-current={current === to ? 'page' : undefined}>{label}</A>)}
        <ThemeToggle />
        <A to={signedIn ? '/app' : '/login'} className="button ghost small-btn">{signedIn ? 'Dashboard' : 'Sign in'}</A>
      </nav>
    </header>
  );
}

const FOOTER: [string, [string, string][]][] = [
  ['Product', [['/', 'Overview'], ['/use-cases', 'Use cases'], ['/free', 'Free'], ['/demo', 'Live demo'], ...(iosAppUrl() ? [[iosAppUrl()!, 'iPhone app'] as [string, string]] : []), ['/status', 'Status']]],
  ['Developers', [['/docs', 'Documentation'], ['/engineering', 'Engineering'], ['/technology', 'Technology'], ['/benchmarks', 'Benchmarks'], [REPO, 'Source code']]],
  ['Company', [['/about', 'About'], ['/hire', 'Hire Baseem'], ['/contact', 'Contact'], [CYCLEBYTE, 'Cyclebyte']]],
  ['Legal', [['/privacy', 'Privacy'], ['/terms', 'Terms of Service'], ['/security', 'Security'], [`${REPO}/blob/main/LICENSE`, 'License (Apache-2.0)']]],
];

export function SiteFooter() {
  return (
    <footer className="site-foot">
      <div className="site-foot-brand">
        <A to="/" className="brand"><Logo size={20} /> <span className="brand-word">Conspectus</span></A>
        <p className="small muted">On-demand IoT monitoring and research infrastructure. Conspectus is Latin for view, observation, survey.</p>
        <p className="small muted">A <a href={CYCLEBYTE} rel="noreferrer">Cyclebyte</a> project · free to use · open source</p>
        <p className="small muted">Built for people. Not profit. No ads, no tracking, no subscriptions.</p>
      </div>
      {FOOTER.map(([title, links]) => (
        <nav key={title} aria-label={title} className="site-foot-col">
          <h2>{title}</h2>
          <ul>{links.map(([to, label]) => <li key={label}><A to={to}>{label}</A></li>)}</ul>
        </nav>
      ))}
      <p className="site-foot-legal small muted">Map data © OpenStreetMap contributors via OpenFreeMap.</p>
    </footer>
  );
}

/** A public content page: header, hero, sections, footer. */
export function SitePage({ path, eyebrow, title, lede, children, signedIn, aside }: {
  path: string; eyebrow: string; title: string; lede: ReactNode; children: ReactNode; signedIn?: boolean; aside?: ReactNode;
}) {
  usePageMeta(path);
  return (
    <div className="lp site">
      <a className="skip-link" href="#main">Skip to content</a>
      <SiteHeader current={path} signedIn={signedIn} />
      <main id="main" tabIndex={-1}>
        <section className={`site-hero${aside ? ' with-aside' : ''}`}>
          <div>
            <p className="eyebrow">{eyebrow}</p>
            <h1>{title}</h1>
            <div className="lede">{lede}</div>
          </div>
          {aside}
        </section>
        {children}
      </main>
      <SiteFooter />
    </div>
  );
}

export function Section({ id, title, kicker, children, band }: { id: string; title: string; kicker?: string; children: ReactNode; band?: boolean }) {
  return (
    <section id={id} className={band ? 'lp-band site-band' : 'lp-section'} aria-labelledby={`${id}-t`}>
      {kicker && <p className="site-kicker">{kicker}</p>}
      <h2 id={`${id}-t`}>{title}</h2>
      {children}
    </section>
  );
}

/** Page-local table of contents (long pages). */
export function Toc({ items }: { items: [string, string][] }) {
  return (
    <nav className="site-toc" aria-label="On this page">
      <span className="site-kicker">On this page</span>
      <ul>{items.map(([id, label]) => <li key={id}><a href={`#${id}`}>{label}</a></li>)}</ul>
    </nav>
  );
}

export function Stats({ items }: { items: [string, string, string?][] }) {
  return (
    <dl className="site-stats">
      {items.map(([v, k, note]) => <div key={k}><dt>{k}</dt><dd><strong>{v}</strong>{note && <span>{note}</span>}</dd></div>)}
    </dl>
  );
}

export function Cards({ items, cols = 3 }: { items: [string, ReactNode][]; cols?: 2 | 3 }) {
  return <div className={`site-cards cols-${cols}`}>{items.map(([t, d]) => <div key={t} className="site-card"><h3>{t}</h3><div>{d}</div></div>)}</div>;
}

export function Note({ kind = 'info', title, children }: { kind?: 'info' | 'warn'; title: string; children: ReactNode }) {
  return <aside className={`site-note ${kind}`} aria-label={title}><strong>{title}</strong><div>{children}</div></aside>;
}

export function Adr({ n, children }: { n: string; children?: ReactNode }) {
  const files: Record<string, string> = ADR_FILES;
  return <a href={`${REPO}/blob/main/docs/adr/${files[n] ?? ''}`} rel="noreferrer" className="site-adr">{children ?? `ADR ${n}`}</a>;
}

const ADR_FILES: Record<string, string> = {
  '0001': '0001-docker-only.md', '0002': '0002-event-isolation-and-orchestration.md', '0003': '0003-durable-rest-ingestion.md',
  '0004': '0004-lean-frontend.md', '0005': '0005-runtime-and-images.md', '0007': '0007-capacity-dedicated-containers-confirmed.md',
  '0008': '0008-mqtt-ingestion.md', '0009': '0009-websocket-ingestion.md', '0010': '0010-live-dashboard-push.md',
  '0011': '0011-traefik-routing-and-tls.md', '0012': '0012-historical-playback.md', '0013': '0013-research-analytics.md',
  '0014': '0014-pdf-reports.md', '0015': '0015-event-archive.md', '0016': '0016-lorawan-adapters.md', '0017': '0017-collaborator-roles.md',
  '0018': '0018-public-events-and-ip-allowlists.md', '0024': '0024-installable-app.md', '0025': '0025-prometheus-grafana.md',
  '0026': '0026-beta-limits-rate-limits-receipts.md', '0027': '0027-alert-engine.md', '0028': '0028-device-onboarding-and-sdks.md',
  '0030': '0030-map-tools-and-providers.md', '0031': '0031-capacity-management.md', '0032': '0032-design-system.md',
  '0033': '0033-benchmarks-and-capacity-defaults.md', '0034': '0034-tiers-reporting-interval-and-full-scale-fixes.md',
  '0035': '0035-background-jobs-at-full-scale.md', '0036': '0036-security-hardening.md', '0037': '0037-azure-deployment-preparation.md',
  '0038': '0038-digitalocean-single-droplet.md',
};

/**
 * Horizontal bar chart (single series, or before/after pairs). Values are drawn to one linear axis; each
 * bar has a hover title and the figure is followed by its data table (identity is never colour-alone).
 */
export function BarChart({ title, unit, rows, max, caption, log }: {
  title: string; unit: string; rows: { label: string; value: number; before?: number; note?: string }[]; max?: number; caption?: ReactNode; log?: boolean;
}) {
  const hasBefore = rows.some((r) => r.before !== undefined);
  const top = max ?? Math.max(...rows.flatMap((r) => [r.value, r.before ?? 0]));
  const scale = (v: number) => (log ? Math.log10(Math.max(v, 1)) / Math.log10(Math.max(top, 10)) : v / top) * 100;
  const fmt = (v: number) => `${v.toLocaleString('en-US')} ${unit}`;
  return (
    <figure className="site-chart">
      <figcaption><strong>{title}</strong>{log && <span className="small muted"> · logarithmic scale</span>}</figcaption>
      {hasBefore && <div className="site-legend small" aria-hidden="true"><span><i className="sw before" />Before</span><span><i className="sw after" />After</span></div>}
      <div className="site-bars" role="img" aria-label={`${title}. ${rows.map((r) => `${r.label}: ${r.before !== undefined ? `before ${fmt(r.before)}, after ` : ''}${fmt(r.value)}`).join('; ')}`}>
        {rows.map((r) => (
          <div key={r.label} className="site-bar-row">
            <span className="site-bar-label">{r.label}</span>
            <div className="site-bar-track">
              {r.before !== undefined && <Bar pct={scale(r.before)} before text={fmt(r.before)} title={`Before: ${fmt(r.before)}`} />}
              <Bar pct={scale(r.value)} text={`${fmt(r.value)}${r.note ? ` · ${r.note}` : ''}`} title={`${hasBefore ? 'After: ' : ''}${fmt(r.value)}`} />
            </div>
          </div>
        ))}
      </div>
      {caption && <p className="small muted site-chart-cap">{caption}</p>}
    </figure>
  );
}

/** One bar: the value sits inside long bars and beside short ones, where it may wrap on small screens. */
function Bar({ pct, text, title, before }: { pct: number; text: string; title: string; before?: boolean }) {
  const inside = pct > 62;
  return (
    <div className="site-bar-line">
      <div className={`site-bar${before ? ' before' : ''}${inside ? ' inside' : ''}`} style={{ width: `${Math.max(pct, 0.6)}%` }} title={title}>{inside && <span>{text}</span>}</div>
      {!inside && <span className="site-bar-val">{text}</span>}
    </div>
  );
}

export function DataTable({ head, rows, caption }: { head: string[]; rows: ReactNode[][]; caption?: string }) {
  return (
    <div className="site-table-wrap" tabIndex={0} role="region" aria-label={caption ?? head.join(', ')}>
      <table className="site-table">
        {caption && <caption>{caption}</caption>}
        <thead><tr>{head.map((h) => <th key={h} scope="col">{h}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => j === 0 ? <th key={j} scope="row">{c}</th> : <td key={j}>{c}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

export function Code({ title, children }: { title?: string; children: string }) {
  return <div className="site-code">{title && <div className="lp-code-title">{title}</div>}<pre className="lp-code" tabIndex={0}>{children}</pre></div>;
}
