import { navigate } from '../api';
import { Logo } from '../Logo';

const features = [
  ['Isolated by design', 'Every research event gets its own database container, worker, network, volume and credentials. Nothing is shared between events.'],
  ['Your telemetry schema', 'Define key-value fields, units, ranges and enumerations without code. Map any fields to latitude and longitude.'],
  ['Reliable ingestion', 'An acknowledgement means your data is durably stored. Duplicates, retries, batches and late uploads are handled correctly.'],
  ['Live operating picture', 'Watch devices move on a live map, inspect any device, and get geofence and threshold alerts in real time.'],
  ['Your data, your exports', 'Download original payloads as JSONL with a full metadata envelope, or flattened CSV for analysis.'],
  ['Ephemeral, with receipts', 'Environments are destroyed at expiry. You get a deletion receipt listing every verified removal.'],
];

export function Landing({ signedIn }: { signedIn: boolean }) {
  const go = (e: React.MouseEvent) => { e.preventDefault(); navigate(signedIn ? '/app' : '/login'); };
  return (
    <div className="landing">
      <header className="landing-nav">
        <span className="brand"><Logo size={28} /> Conspectus</span>
        <a className="button ghost" href="/login" onClick={go}>{signedIn ? 'Open dashboard' : 'Sign in'}</a>
      </header>
      <section className="hero">
        <p className="eyebrow">Temporary common operating pictures for IoT field research</p>
        <h1>Observe. Analyze. Discover.</h1>
        <p className="lede">
          Book a research event and Conspectus provisions a dedicated, isolated environment for it. Connect your drones, buoys and sensors,
          watch them live on a map, export your raw data — and when the event ends, everything is destroyed with a receipt.
        </p>
        <div className="hero-actions">
          <a className="button demo-cta" href="/demo" data-testid="launch-demo">Launch live demo</a>
          <a className="button ghost" href="/login" onClick={go}>{signedIn ? 'Go to your events' : 'Start a research event'}</a>
          <a className="button ghost" href="https://github.com/ba5eem/Conspectus" rel="noreferrer">View source</a>
        </div>
        <div className="hero-art" aria-hidden="true">
          <svg viewBox="0 0 600 220" preserveAspectRatio="xMidYMid slice">
            <defs>
              <radialGradient id="g" cx="50%" cy="50%" r="50%"><stop offset="0" stopColor="var(--accent)" stopOpacity="0.25" /><stop offset="1" stopColor="var(--accent)" stopOpacity="0" /></radialGradient>
            </defs>
            <rect width="600" height="220" fill="url(#g)" />
            {[60, 110, 160].map((r) => <circle key={r} cx="300" cy="110" r={r} fill="none" stroke="var(--accent)" strokeOpacity="0.25" />)}
            <polygon points="240,70 360,60 380,150 250,165" fill="var(--accent)" fillOpacity="0.08" stroke="var(--accent)" strokeDasharray="4 4" />
            {[[200, 90], [320, 100], [410, 140], [280, 150], [150, 160], [460, 70]].map(([x, y], i) => (
              <g key={i}><circle cx={x} cy={y} r="5" fill="var(--accent)" /><circle cx={x} cy={y} r="11" fill="none" stroke="var(--accent)" strokeOpacity="0.4" /></g>
            ))}
          </svg>
        </div>
      </section>
      <section className="features">
        {features.map(([t, d]) => (
          <article key={t} className="card"><h3>{t}</h3><p className="muted">{d}</p></article>
        ))}
      </section>
      <footer className="landing-foot muted">
        Apache-2.0 open source · Self-hostable on a single small VM · <a href="/status">System status</a> · Map data © OpenStreetMap contributors via OpenFreeMap
      </footer>
    </div>
  );
}
