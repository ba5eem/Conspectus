import { A, Section, SitePage } from '../Site';

/**
 * Free forever (owner decision 2026-12-04, ADR 0042). Conspectus has no prices, plans, payments or paid tiers.
 * The limits below exist to share one server fairly; they are not an upsell.
 */
const LIMITS: [string, string][] = [
  ['Devices per event', 'up to 100'],
  ['Reporting rate', 'one reading per device every 10 s (by measurement time; buffered and batch uploads are fine)'],
  ['Live operation', 'up to 3 days, plus up to 7 days of pre-event testing and 48 hours of post-event analysis'],
  ['Storage', 'about 4 GiB per event: enough for a full-size event with typical payloads'],
  ['Provisioned events', '1 per account at a time'],
  ['Your data', 'every reading in JSON Lines with the original payload, plus CSV, GeoJSON and Parquet; a complete archive with checksums'],
  ['Analysis', 'research analytics and PDF reports, for a full-size event'],
];

/** The promise, shown on the home page and on /free. */
export function FreeForeverPromise() {
  return (
    <div className="free-promise" data-testid="free-promise">
      <p className="free-promise-head">Built for people. Not profit.</p>
      <p className="free-promise-list">Free forever. No ads. No tracking. No subscriptions. No in-app purchases.</p>
      <p className="free-promise-sig" aria-label="Cyclebyte">C Y C L E B Y T E</p>
    </div>
  );
}

export function FreePage({ signedIn }: { signedIn?: boolean }) {
  return (
    <SitePage path="/free" signedIn={signedIn} eyebrow="Free forever" title="Built for people. Not profit."
      lede={<p>Conspectus is free for everyone, for good. There are no plans to choose, nothing to pay and no payment details to enter: anyone can register and run an event.</p>}>
      <Section id="promise" title="The promise">
        <FreeForeverPromise />
      </Section>
      <Section id="limits" title="Fair limits" band>
        <div className="site-prose">
          <p>Conspectus runs on one small server shared by every researcher. These limits keep it fair and reliable for everyone. They are the same for every account.</p>
        </div>
        <div className="site-table-wrap" tabIndex={0} role="region" aria-label="Limits">
          <table className="site-table" data-testid="limits"><tbody>{LIMITS.map(([k, v]) => <tr key={k}><th scope="row">{k}</th><td>{v}</td></tr>)}</tbody></table>
        </div>
        <p className="small muted">Why 10 seconds? One reading per device every 10 s keeps a full three-day, 100-device event within its storage quota and leaves capacity for others.</p>
        <div className="hero-actions site-actions"><A to={signedIn ? '/app' : '/login'} className="button">Start an event</A><A to="/demo" className="button ghost">Open the live demo</A></div>
      </Section>
    </SitePage>
  );
}
