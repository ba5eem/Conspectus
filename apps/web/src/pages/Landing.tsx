import { navigate } from '../api';
import { Logo } from '../Logo';
import { ThemeToggle } from '../theme';

/** Public landing page (S26, SPEC §22): what Conspectus is, for whom, how it works, and what's free. */
const REPO = 'https://github.com/ba5eem/Conspectus';

const STEPS: [string, string, string][] = [
  ['01', 'Reserve', 'Pick dates and expected devices. Capacity is checked and reserved for the whole lifecycle; you get a confirmation.'],
  ['02', 'Preflight', 'Up to 7 days before the start, a dedicated environment is created. Connect devices, test alerts, rehearse with simulated devices.'],
  ['03', 'Live', 'Up to 3 days of operation: live map, alerts, an inspector for every message, collaborators watching the same picture.'],
  ['04', 'Analyse', '48 hours after the end for playback, analytics, PDF reports and complete exports. Late, buffered uploads still count.'],
  ['05', 'Destroyed', 'Containers, database, volume, network and credentials are removed. You get a signed deletion receipt.'],
];

const CAPABILITIES: [string, string][] = [
  ['Isolated by design', 'Each event runs in its own containers: database, worker, network, volume and credentials. Nothing is shared between events.'],
  ['Live operating picture', 'Devices on a MapLibre map with trails, clustering, 3D altitude, geofences, measurement and KML/GeoJSON overlays.'],
  ['Your telemetry, your schema', 'Define fields, units, ranges, enumerations and warning levels without code; map any of them to position, battery or signal.'],
  ['No-code alerts', 'Thresholds, conditions, geofence entry, exit and dwell, proximity between devices and offline detection, with severity, cooldowns and acknowledgement.'],
  ['Reliable by default', 'An acknowledgement means the data is stored. Duplicates, retries, batches, out-of-order and delayed uploads are handled; delayed data never raises a current alarm.'],
  ['Playback and analytics', 'Scrub through the experiment, compare devices, and compute availability, distance, speed, zone time and outliers, with methods and limitations stated.'],
  ['Reports and exports', 'Publication-friendly PDF reports, plus JSON Lines with original payloads, CSV, Excel, Parquet and GeoJSON in one checksummed archive.'],
  ['Built-in simulator', 'Rehearse with simulated drones, vehicles or sensors (dropouts, duplicates and faults included) through the real ingestion pipeline.'],
];

const USE_CASES: [string, string][] = [
  ['Drone and swarm research', 'Formation flights, altitude limits, no-fly geofences, battery margins.'],
  ['Environmental monitoring', 'Stationary sensor networks, air and water quality, weather stations.'],
  ['Robotics field trials', 'Ground robots and AGVs: proximity alerts, coverage, availability.'],
  ['Search and rescue exercises', 'Team trackers, sector geofences, offline detection, after-action playback.'],
  ['Engineering test campaigns', 'Prototype telemetry over MQTT or HTTPS with a clean export at the end.'],
  ['Teaching and workshops', 'Spin up a picture for a class, rehearse with simulated devices, tear it down.'],
];

export function Landing({ signedIn }: { signedIn: boolean }) {
  const go = (to: string) => (e: React.MouseEvent) => { e.preventDefault(); navigate(signedIn ? '/app' : to); };
  return (
    <div className="lp">
      <a className="skip-link" href="#main">Skip to content</a>
      <header className="lp-nav">
        <a className="brand" href="/" aria-label="Conspectus home"><Logo size={26} /> <span className="brand-word">Conspectus</span></a>
        <nav aria-label="Main">
          <a href="#how">How it works</a><a href="#capabilities">Capabilities</a><a href="#beta">Free beta</a><a href="/pricing">Pricing</a>
          <a href={`${REPO}/blob/main/docs/integrations/devices.md`} rel="noreferrer">Docs</a><a href="/status">Status</a>
          <ThemeToggle />
          <a className="button ghost small-btn" href="/login" onClick={go('/login')}>{signedIn ? 'Dashboard' : 'Sign in'}</a>
        </nav>
      </header>

      <main id="main">
        <section className="lp-hero">
          <div className="lp-hero-copy">
            <p className="eyebrow">Observe. Analyze. Discover.</p>
            <h1>Your entire field operation. One unified view.</h1>
            <p className="lede">Deploy temporary IoT environments, visualize connected devices in real time, and turn field telemetry into research results. No infrastructure to manage. When the experiment ends, everything is deleted, with a receipt.</p>
            <div className="hero-actions">
              <a className="button" href="/login" onClick={go('/login')}>{signedIn ? 'Go to your events' : 'Start a research event'}</a>
              <a className="button ghost" href="/demo" data-testid="launch-demo">Launch live demo</a>
              <a className="button ghost" href={`${REPO}/blob/main/docs/integrations/devices.md`} rel="noreferrer">Explore documentation</a>
            </div>
            <p className="small muted">On-demand IoT monitoring and research infrastructure · free public beta · open source (Apache-2.0)</p>
          </div>
          <CopFigure />
        </section>

        <section className="lp-band" aria-labelledby="problem">
          <h2 id="problem">Temporary experiments shouldn't need permanent infrastructure</h2>
          <p>Field studies often last a few days, yet every team ends up building a one-off dashboard, provisioning a database, wiring up MQTT and writing an export script, then forgetting a server that still holds research data. Conspectus gives each experiment its own common operating picture (one shared, live view of every device and alert) on demand, and takes it down when you're done.</p>
        </section>

        <section id="how" className="lp-section" aria-labelledby="how-title">
          <h2 id="how-title">How a research event works</h2>
          <ol className="lp-steps">{STEPS.map(([n, t, d]) => <li key={n}><span className="lp-step-n">{n}</span><strong>{t}</strong><p>{d}</p></li>)}</ol>
        </section>

        <section id="capabilities" className="lp-section" aria-labelledby="cap-title">
          <h2 id="cap-title">Capabilities</h2>
          <dl className="lp-caps">{CAPABILITIES.map(([t, d]) => <div key={t}><dt>{t}</dt><dd>{d}</dd></div>)}</dl>
        </section>

        <section className="lp-section lp-split" aria-labelledby="dev-title">
          <div>
            <h2 id="dev-title">Bring your own devices</h2>
            <p>Researchers configure their own firmware. Conspectus speaks the protocols field hardware already uses, and every protocol feeds the same validated, idempotent pipeline.</p>
            <ul className="lp-protocols">
              <li><strong>HTTPS REST</strong> batches of up to 500, acknowledged after commit</li>
              <li><strong>MQTT over TLS</strong> QoS 1, PUBACK only once stored, per-message results</li>
              <li><strong>Secure WebSockets</strong> ordered frames with acknowledgements</li>
              <li><strong>LoRaWAN</strong> via The Things Stack or ChirpStack integrations</li>
            </ul>
            <p className="small">SDKs for <a href={`${REPO}/tree/main/sdk/python`} rel="noreferrer">Python</a> and <a href={`${REPO}/tree/main/sdk/javascript`} rel="noreferrer">JavaScript</a> with offline buffering and retries, plus <a href={`${REPO}/tree/main/examples`} rel="noreferrer">examples</a> for cURL, ESP32, Arduino and Raspberry Pi. Enrollment tokens and QR codes let devices register themselves.</p>
          </div>
          <div>
            <h3 className="lp-code-title">Your schema, your payload</h3>
            <pre className="lp-code" aria-label="Example telemetry message">{`{
  "message_id": "drone-001-000042",
  "device_id":  "drone-001",
  "timestamp":  "2026-12-07T10:30:00Z",
  "latitude":   10.3105,
  "longitude":  123.9784,
  "altitude":   45.2,
  "battery":    78,
  "temperature": 32,
  "flight_mode": "AUTO"
}`}</pre>
            <p className="small muted">Fields are defined in the browser: type, unit, range, enumeration, warning level and how to display them. Schema changes are versioned; every message keeps the version it was validated against.</p>
          </div>
        </section>

        <section className="lp-section" aria-labelledby="uses-title">
          <h2 id="uses-title">Built for researchers and engineers</h2>
          <ul className="lp-uses">{USE_CASES.map(([t, d]) => <li key={t}><strong>{t}</strong><span>{d}</span></li>)}</ul>
        </section>

        <section className="lp-band" aria-labelledby="own-title">
          <h2 id="own-title">Your devices. Your research. Your data.</h2>
          <div className="lp-own">
            <p><strong>No lock-in.</strong> Export everything you collected (original payloads, normalized tables, geofences, alerts, annotations, analytics and report) in open formats with SHA-256 checksums.</p>
            <p><strong>Private by default.</strong> Events are private unless you publish a read-only page, which shows exactly what is public. Operators see metadata, not your telemetry.</p>
            <p><strong>Deleted on schedule.</strong> 48 hours after your event ends its environment is destroyed and you receive a signed receipt. Conspectus makes no claim of forensic erasure: the receipt states exactly what was removed.</p>
            <p><strong>No AI.</strong> Analytics are conventional statistics with their methods and limitations written down.</p>
          </div>
        </section>

        <section id="beta" className="lp-section lp-split" aria-labelledby="beta-title">
          <div>
            <h2 id="beta-title">Free public beta</h2>
            <p>Anyone can register. No payment details.</p>
            <table className="lp-table"><tbody>
              <tr><th>Devices per event</th><td>up to 100</td></tr>
              <tr><th>Reporting rate</th><td>one reading per device every 10 s (buffered uploads welcome)</td></tr>
              <tr><th>Pre-event testing</th><td>up to 7 days</td></tr>
              <tr><th>Live operation</th><td>up to 3 days</td></tr>
              <tr><th>Post-event analysis</th><td>48 hours</td></tr>
              <tr><th>Provisioned events</th><td>1 per account at a time</td></tr>
            </tbody></table>
          </div>
          <div>
            <h2>Coming later</h2>
            <ul className="lp-soon">
              {['Faster reporting intervals', 'Longer studies and more devices', 'Extended data retention', 'Team and institutional workspaces', 'Custom integrations and dedicated capacity'].map((x) => <li key={x}>{x} <span className="badge">coming soon</span></li>)}
            </ul>
            <p><a href="/pricing">See plans and pricing</a></p>
            <p className="small muted">The beta exists to learn what researchers need and what it costs to run. Feedback is built into the app.</p>
          </div>
        </section>

        <section className="lp-cta">
          <h2>See it working in a minute</h2>
          <p>Open a live demo (drones, environmental sensors, robots, search and rescue) without signing up, or schedule your own event.</p>
          <div className="hero-actions"><a className="button" href="/demo">Launch live demo</a><a className="button ghost" href="/login" onClick={go('/login')}>Create an event</a></div>
        </section>
      </main>

      <footer className="lp-foot">
        <span><Logo size={18} /> Conspectus: Latin for view, observation, survey</span>
        <span><a href={REPO} rel="noreferrer">Source</a> · <a href={`${REPO}/blob/main/SECURITY.md`} rel="noreferrer">Security</a> · <a href="/status">Status</a> · Map data © OpenStreetMap contributors via OpenFreeMap</span>
      </footer>
    </div>
  );
}

/** Product figure: a stylized operating picture (survey grid, tracks, geofence, devices, side panel). */
function CopFigure() {
  const pts: [number, number][] = [[118, 160], [182, 118], [250, 150], [300, 96], [210, 210]];
  return (
    <figure className="lp-figure" aria-label="Illustration of the Conspectus operating picture: devices and tracks on a map with a geofence and a status panel">
      <svg viewBox="0 0 520 320" role="img" aria-hidden="true">
        <defs>
          <pattern id="lp-grid" width="26" height="26" patternUnits="userSpaceOnUse"><path d="M26 0H0V26" fill="none" stroke="var(--border)" strokeWidth="1" /></pattern>
        </defs>
        <rect width="520" height="320" fill="var(--panel)" />
        <rect width="370" height="320" fill="url(#lp-grid)" />
        <path d="M0 250 C 80 230, 120 270, 200 240 S 330 200, 370 215" fill="none" stroke="var(--border-strong)" strokeWidth="6" opacity=".6" />
        {[40, 75, 110].map((r) => <circle key={r} cx="215" cy="150" r={r} fill="none" stroke="var(--brass)" strokeOpacity=".35" strokeDasharray="2 5" />)}
        <polygon points="150,95 285,80 300,190 165,205" fill="var(--accent)" fillOpacity=".1" stroke="var(--accent)" strokeDasharray="5 4" />
        <polyline points="60,215 118,160 182,118 250,150 300,96 340,70" fill="none" stroke="var(--viz-1)" strokeWidth="2.5" strokeLinecap="round" />
        {pts.map(([x, y], i) => <g key={i}><circle cx={x} cy={y} r="11" fill="var(--accent)" fillOpacity=".18" /><circle cx={x} cy={y} r="5" fill="var(--accent)" stroke="var(--panel)" strokeWidth="2" /></g>)}
        <g transform="translate(325 64)"><path d="M0 -7 L7 6 L-7 6 Z" fill="var(--warn)" stroke="var(--panel)" strokeWidth="1.5" /></g>
        <rect x="370" width="150" height="320" fill="var(--panel-2)" />
        <line x1="370" y1="0" x2="370" y2="320" stroke="var(--border)" />
        <text x="384" y="26" fontFamily="var(--font-mono)" fontSize="9" letterSpacing="1.5" fill="var(--muted)">LIVE · 5 DEVICES</text>
        {[['drone-01', '78%'], ['drone-02', '64%'], ['buoy-07', '91%'], ['rover-3', '52%']].map(([n, b], i) => (
          <g key={n} transform={`translate(384 ${46 + i * 30})`}><circle cx="4" cy="-3" r="3.5" fill="var(--accent)" /><text x="14" y="0" fontFamily="var(--font-mono)" fontSize="10" fill="var(--text)">{n}</text><text x="122" y="0" textAnchor="end" fontFamily="var(--font-mono)" fontSize="10" fill="var(--muted)">{b}</text></g>))}
        <rect x="384" y="176" width="122" height="34" rx="3" fill="var(--panel)" stroke="var(--warn)" />
        <text x="392" y="190" fontFamily="var(--font-mono)" fontSize="8.5" fill="var(--warn)">WARNING</text>
        <text x="392" y="203" fontFamily="var(--font-sans)" fontSize="9.5" fill="var(--text)">rover-3 left Zone A</text>
        <polyline points="384,290 404,276 424,282 444,262 464,268 484,250 506,256" fill="none" stroke="var(--viz-1)" strokeWidth="1.8" />
        <text x="384" y="244" fontFamily="var(--font-mono)" fontSize="8.5" letterSpacing="1" fill="var(--muted)">TEMPERATURE °C</text>
      </svg>
    </figure>
  );
}
