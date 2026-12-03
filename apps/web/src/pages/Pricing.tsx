import { Logo } from '../Logo';
import { SiteFooter } from '../site/Site';

/**
 * Public plans page (S27 follow-up, ADR 0034). Only the free beta exists. Paid tiers are announced as "coming
 * soon" without prices or committed limits: there is no billing, and nothing here is an offer.
 */
const FREE: [string, string][] = [
  ['Devices per event', 'up to 100'],
  ['Reporting rate', 'one reading per device every 10 s (by measurement time; buffered and batch uploads are fine)'],
  ['Live operation', 'up to 3 days, plus up to 7 days of pre-event testing and 48 hours of post-event analysis'],
  ['Storage', 'about 4 GiB per event: enough for a full free-beta event with typical payloads'],
  ['Provisioned events', '1 per account at a time'],
  ['Your data', 'every reading in JSON Lines with the original payload, plus CSV, GeoJSON and Parquet; a complete archive with checksums'],
  ['Analysis', 'research analytics and PDF reports, for a full-size free-beta event'],
];

const SOON: { name: string; who: string; items: string[] }[] = [
  { name: 'Professional', who: 'For research groups that need more than the beta.', items: ['Faster reporting intervals', 'Longer studies and more devices', 'Extended data retention'] },
  { name: 'Enterprise', who: 'For institutions and long-running programmes.', items: ['Dedicated capacity', 'Institutional workspaces and roles', 'Custom integrations and support'] },
];

export function PricingPage() {
  return (
    <div className="shell">
      <header className="topbar"><a href="/" className="brand"><Logo size={24} /> <span className="brand-word">Conspectus</span></a><span className="small topbar-note">Plans</span></header>
      <main className="content pricing-page" id="main">
        <h1>Plans</h1>
        <p className="muted">Conspectus is in a free public beta. Paid plans are planned but not available yet, and they have no prices or limits to announce.</p>
        <div className="pricing-grid">
          <section className="card pricing-plan" aria-labelledby="plan-free" data-testid="plan-free">
            <h2 id="plan-free">Free beta <span className="badge ok">available</span></h2>
            <p className="muted small">Anyone can register. No payment details.</p>
            <table className="kv"><tbody>{FREE.map(([k, v]) => <tr key={k}><th>{k}</th><td>{v}</td></tr>)}</tbody></table>
            <p><a className="button" href="/login">Start an event</a></p>
          </section>
          {SOON.map((p) => (
            <section key={p.name} className="card pricing-plan soon" aria-labelledby={`plan-${p.name}`} data-testid={`plan-${p.name.toLowerCase()}`}>
              <h2 id={`plan-${p.name}`}>{p.name} <span className="badge">coming soon</span></h2>
              <p className="muted small">{p.who}</p>
              <ul>{p.items.map((x) => <li key={x}>{x}</li>)}</ul>
              <p className="muted small">Not available yet. Tell us what you need with the feedback button inside the app.</p>
            </section>
          ))}
        </div>
        <p className="muted small">Why 10 seconds? The free beta runs on one small server shared by every researcher. One reading per device every 10 s keeps a full three-day, 100-device event within its storage quota and leaves capacity for others.</p>
      </main>
      <div className="lp"><SiteFooter /></div>
    </div>
  );
}
