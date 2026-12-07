import { useEffect, useRef, useState, type ReactNode } from 'react';
import { navigate } from '../api';
import { Logo } from '../Logo';
import { ThemeToggle } from '../theme';
import { SiteFooter } from '../site/Site';
import { iosAppUrl } from '#shared/site.ts';

/**
 * Public landing page (S26, redesigned for issue #33): less reading, more showing. An animated operating
 * picture, a number strip, a before/after comparison, a live mini-dashboard and short capability cards.
 * Motion pauses when the page is hidden or off screen and is disabled for prefers-reduced-motion.
 */

/** Seconds since mount, advancing at ~20 fps while visible; frozen when the user prefers reduced motion. */
function useClock(ref: React.RefObject<Element | null>): number {
  const [t, setT] = useState(8);
  useEffect(() => {
    if (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let visible = true, raf = 0, last = 0, acc = 8;
    const io = typeof IntersectionObserver === 'function' && ref.current ? new IntersectionObserver(([e]) => { visible = e.isIntersecting; }) : null;
    if (io && ref.current) io.observe(ref.current);
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      if (!visible || document.hidden) { last = now; return; }
      if (now - last < 50) return;
      acc += last ? Math.min(now - last, 100) / 1000 : 0; last = now; setT(acc);
    };
    raf = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(raf); io?.disconnect(); };
  }, [ref]);
  return t;
}

const CAPABILITIES: [string, string, ReactNode][] = [
  ['Isolated by design', 'Every event gets its own database, worker, network and credentials.', <path key="i" d="M4 7l8-4 8 4v6c0 4-3.5 7-8 8-4.5-1-8-4-8-8z" />],
  ['Live operating picture', 'Every device on one map: trails, geofences, 3D altitude, clustering.', <><circle key="a" cx="12" cy="12" r="8" /><circle key="b" cx="12" cy="12" r="2.5" /><path key="c" d="M12 2v3M12 19v3M2 12h3M19 12h3" /></>],
  ['Your schema, no code', 'Define fields, units and warning levels in the browser.', <path key="s" d="M5 5h14M5 10h10M5 15h14M5 20h8" />],
  ['Alerts that matter', 'Thresholds, geofences, proximity and offline detection.', <path key="b" d="M12 3a6 6 0 016 6v4l2 3H4l2-3V9a6 6 0 016-6zM10 19a2 2 0 004 0" />],
  ['Nothing gets lost', 'Acknowledged only once stored. Retries, duplicates and buffers handled.', <path key="c" d="M5 12l4 4 10-10" />],
  ['Results, not raw logs', 'Playback, analytics, PDF reports and a checksummed archive.', <path key="r" d="M4 20V10M10 20V4M16 20v-7M22 20H2" />],
];

const BEFORE = ['Weeks building a one-off dashboard', 'A database, broker and certificates to maintain', 'An export script nobody documents', 'A forgotten server still holding research data'];
const AFTER = ['A live picture in minutes', 'Infrastructure created for you, on schedule', 'Complete exports in open formats', 'Destroyed afterwards, with a signed receipt'];

export function Landing({ signedIn }: { signedIn: boolean }) {
  const go = (to: string) => (e: React.MouseEvent) => { e.preventDefault(); navigate(signedIn ? '/app' : to); };
  return (
    <div className="lp lp2">
      <a className="skip-link" href="#main">Skip to content</a>
      <header className="lp-nav">
        <a className="brand" href="/" aria-label="Conspectus home"><Logo size={26} /> <span className="brand-word">Conspectus</span></a>
        <nav aria-label="Main">
          <a href="/use-cases">Use cases</a><a href="/free">Free</a><a href="/docs">Docs</a><a href="/demo">Demo</a><a href="/about">About</a>
          <ThemeToggle />
          <a className="button ghost small-btn" href="/login" onClick={go('/login')}>{signedIn ? 'Dashboard' : 'Sign in'}</a>
        </nav>
      </header>

      <main id="main">
        <section className="lp-hero">
          <div className="lp-hero-copy">
            <p className="eyebrow">Observe. Analyze. Discover.</p>
            <h1>Your entire field operation. One unified view.</h1>
            <p className="lede">A live map for every device in your experiment, on demand. When it's over, you keep the data and the infrastructure disappears.</p>
            <div className="hero-actions">
              <a className="button" href="/login" onClick={go('/login')}>{signedIn ? 'Go to your events' : 'Start a research event'}</a>
              <a className="button ghost" href="/demo" data-testid="launch-demo">Launch live demo</a>
            </div>
            <p className="small muted">Free · no ads · no tracking · open source</p>
          </div>
          <LivePicture />
        </section>

        <dl className="lp2-numbers" aria-label="Conspectus at a glance">
          {[['4', 'protocols: HTTPS, WebSocket, MQTT, LoRaWAN'], ['100', 'devices per event, at no cost'], ['0', 'servers for you to set up or maintain'], ['1', 'signed receipt when everything is deleted']].map(([n, l]) => (
            <div key={l}><dt>{l}</dt><dd>{n}</dd></div>
          ))}
        </dl>

        <section className="lp2-compare" aria-labelledby="compare-title">
          <h2 id="compare-title">Temporary experiments shouldn't need permanent infrastructure</h2>
          <div className="lp2-compare-grid">
            <div className="lp2-col before"><h3>Without Conspectus</h3><ul>{BEFORE.map((x) => <li key={x}>{x}</li>)}</ul></div>
            <div className="lp2-arrow" aria-hidden="true">→</div>
            <div className="lp2-col after"><h3>With Conspectus</h3><ul>{AFTER.map((x) => <li key={x}>{x}</li>)}</ul></div>
          </div>
        </section>

        <section id="how" className="lp-section" aria-labelledby="how-title">
          <h2 id="how-title">How a research event works</h2>
          <Lifecycle />
        </section>

        <section className="lp-section" aria-labelledby="dash-title">
          <div className="lp2-head"><h2 id="dash-title">Watch your experiment as it happens</h2><p className="muted">Readings, alerts and battery levels update live for everyone on your team.</p></div>
          <MiniDashboard />
        </section>

        {iosAppUrl() && (
          <section id="iphone" className="lp-section lp-split lp-app" aria-labelledby="app-title">
            <div>
              <p className="lp-app-eyebrow">iPhone app</p>
              <h2 id="app-title">Follow the event from the field</h2>
              <p>Invited to an event? Watch its live map, devices and alerts on your iPhone. If the organiser allows it, share your own location so the team can see where everyone is, and stop whenever you like.</p>
              <ul className="lp-app-points">
                <li>Live map, devices and alerts</li>
                <li>Share your location only when you choose</li>
                <li>Try the demos without an account</li>
              </ul>
              <p className="lp-app-cta">
                <a className="button" href={iosAppUrl()!} rel="noreferrer" data-testid="get-ios-app">Get the iPhone app</a>
                <span className="small muted">Free to use · iOS 18 or later</span>
              </p>
            </div>
            <figure className="lp-app-phone">
              <img className="lp-app-light" src="/img/app-demo-light.jpg" alt="The Conspectus iPhone app showing simulated drones on a live map of Venice" width="461" height="1000" loading="lazy" />
              <img className="lp-app-dark" src="/img/app-demo-dark.jpg" alt="" width="461" height="1000" loading="lazy" />
            </figure>
          </section>
        )}

        <section id="capabilities" className="lp-section" aria-labelledby="cap-title">
          <h2 id="cap-title">Everything a field study needs</h2>
          <div className="lp2-caps">{CAPABILITIES.map(([t, d, icon]) => (
            <div key={t} className="lp2-cap">
              <svg viewBox="0 0 24 24" aria-hidden="true">{icon}</svg>
              <h3>{t}</h3><p>{d}</p>
            </div>))}
          </div>
        </section>

        <section className="lp-section lp-split" aria-labelledby="dev-title">
          <div>
            <h2 id="dev-title">Bring your own devices</h2>
            <p>If it can send a web request or an MQTT message, it can talk to Conspectus. SDKs handle buffering and retries for you.</p>
            <div className="lp2-chips">{['HTTPS REST', 'MQTT over TLS', 'WebSockets', 'LoRaWAN', 'Python SDK', 'JavaScript SDK', 'ESP32', 'Raspberry Pi'].map((x) => <span key={x}>{x}</span>)}</div>
            <p><a href="/docs">Read the developer docs</a></p>
          </div>
          <pre className="lp-code" tabIndex={0} role="region" aria-label="Example telemetry message">{`curl -X POST https://my-event.conspectus.cyclebyte.dev/api/v1/telemetry \\
  -H "Authorization: Bearer $DEVICE_TOKEN" \\
  -d '{"message_id":"drone-1-42","timestamp":"2026-12-07T10:30:00Z",
       "latitude":45.4344,"longitude":12.3388,"battery":78}'

{ "accepted": 1, "duplicates": 0, "rejected": 0 }`}</pre>
        </section>

        <section className="lp-section" aria-labelledby="uses-title">
          <div className="lp2-head"><h2 id="uses-title">Built for field research</h2><a href="/use-cases">Explore use cases →</a></div>
          <div className="lp2-uses">{[['Drones', 'Swarms, search patterns, no-fly zones'], ['Environment', 'Air, water and weather sensor networks'], ['Robotics', 'Ground robots and autonomous trials'], ['Search & rescue', 'Team trackers and sector geofences'], ['GPS tracking', 'Mobility and movement studies'], ['Teaching', 'A live picture for a class, then gone']].map(([t, d]) => (
            <a key={t} href="/use-cases" className="lp2-use"><strong>{t}</strong><span>{d}</span></a>))}
          </div>
        </section>

        <section id="beta" className="lp2-beta" aria-labelledby="beta-title">
          <div>
            <h2 id="beta-title">Built for people. Not profit.</h2>
            <p>Free to use. No ads. No tracking. No subscriptions. No in-app purchases.</p>
            <p className="free-promise-sig" aria-label="Cyclebyte">C Y C L E B Y T E</p>
          </div>
          <dl>{[['100', 'devices'], ['10 s', 'reporting'], ['3 days', 'live'], ['48 h', 'to analyse']].map(([v, k]) => <div key={k}><dd>{v}</dd><dt>{k}</dt></div>)}</dl>
          <div className="hero-actions"><a className="button" href="/login" onClick={go('/login')}>Create an event</a><a className="button ghost" href="/free">Fair limits</a></div>
        </section>

        <section className="lp-cta">
          <h2>See it working in a minute</h2>
          <p>Open the live demo without signing up: drones searching a lagoon, sensors, robots and a rescue exercise.</p>
          <div className="hero-actions"><a className="button" href="/demo">Launch live demo</a><a className="button ghost" href="/login" onClick={go('/login')}>Create an event</a></div>
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}

/* ---------------------------------------------------------------- figures */

const W = 520, H = 330, MAPW = 360;
/** Animated operating picture: drones sweeping lanes, a rover on a loop, a geofence that triggers an alert. */
function LivePicture() {
  const ref = useRef<SVGSVGElement>(null);
  const t = useClock(ref);
  const sweep = (k: number, ox: number, oy: number, w: number, lanes: number, speed: number) => {
    const len = lanes * w + (lanes - 1) * 26; let d = ((t * speed + k * 97) % (2 * len));
    if (d > len) d = 2 * len - d; // back and forth
    for (let l = 0; l < lanes; l++) {
      if (d <= w) return [ox + (l % 2 ? w - d : d), oy + l * 26];
      d -= w; if (l < lanes - 1) { if (d <= 26) return [ox + (l % 2 ? 0 : w), oy + l * 26 + d]; d -= 26; }
    }
    return [ox, oy];
  };
  const drones = [sweep(0, 40, 50, 120, 4, 22), sweep(1, 200, 60, 110, 4, 19), sweep(2, 70, 200, 130, 3, 25)];
  const a = t / 6;
  const rover = [250 + 70 * Math.cos(a), 220 + 45 * Math.sin(a)];
  const inZone = rover[0] > 255 && rover[0] < 330 && rover[1] > 170 && rover[1] < 230;
  const readings = 18240 + Math.floor(t * 6.3);
  const spark = Array.from({ length: 24 }, (_, i) => 22 + 9 * Math.sin((t * 0.9 + i) / 2.4) + 5 * Math.sin((t * 0.4 + i) * 1.3));
  return (
    <figure className="lp-figure" aria-label="Animated illustration of the Conspectus operating picture: drones sweeping search lanes and a rover crossing a geofence that raises an alert">
      <svg ref={ref} viewBox={`0 0 ${W} ${H}`} role="img" aria-hidden="true">
        <defs><pattern id="lp2-grid" width="24" height="24" patternUnits="userSpaceOnUse"><path d="M24 0H0V24" fill="none" stroke="var(--border)" strokeWidth="1" /></pattern></defs>
        <rect width={W} height={H} fill="var(--panel)" />
        <rect width={MAPW} height={H} fill="url(#lp2-grid)" />
        <path d="M0 290 C 90 250, 150 300, 230 270 S 330 230, 360 245" fill="none" stroke="var(--info)" strokeOpacity=".25" strokeWidth="18" />
        <rect x="255" y="170" width="75" height="60" fill={inZone ? 'var(--warn)' : 'var(--accent)'} fillOpacity=".12" stroke={inZone ? 'var(--warn)' : 'var(--accent)'} strokeDasharray="5 4" />
        <text x="259" y="164" fontFamily="var(--font-mono)" fontSize="9" fill="var(--muted)">ZONE A</text>
        {[[40, 50, 120, 4], [200, 60, 110, 4], [70, 200, 130, 3]].map(([x, y, w, l], i) => (
          <polyline key={i} points={Array.from({ length: l as number }, (_, k) => k % 2 ? `${x + w} ${y + k * 26} ${x} ${y + k * 26}` : `${x} ${y + k * 26} ${x + w} ${y + k * 26}`).join(' ')} fill="none" stroke="var(--viz-1)" strokeOpacity=".22" strokeDasharray="3 4" />
        ))}
        {drones.map(([x, y], i) => <g key={i}><circle cx={x} cy={y} r="12" fill="var(--accent)" fillOpacity=".16" /><circle cx={x} cy={y} r="5" fill="var(--accent)" stroke="var(--panel)" strokeWidth="2" /></g>)}
        <g transform={`translate(${rover[0]} ${rover[1]})`}><rect x="-5" y="-5" width="10" height="10" rx="2" fill="var(--viz-2)" stroke="var(--panel)" strokeWidth="2" /></g>
        <rect x={MAPW} width={W - MAPW} height={H} fill="var(--panel-2)" />
        <line x1={MAPW} y1="0" x2={MAPW} y2={H} stroke="var(--border)" />
        <circle cx={MAPW + 16} cy="22" r="4" fill="var(--accent)"><title>live</title></circle>
        <text x={MAPW + 26} y="26" fontFamily="var(--font-mono)" fontSize="9" letterSpacing="1.5" fill="var(--muted)">LIVE · 4 DEVICES</text>
        <text x={MAPW + 14} y="58" fontFamily="var(--font-mono)" fontSize="22" fill="var(--text)">{readings.toLocaleString('en-US')}</text>
        <text x={MAPW + 14} y="72" fontFamily="var(--font-mono)" fontSize="8.5" letterSpacing="1" fill="var(--muted)">READINGS STORED</text>
        {[['drone-1', 82 - (t / 9) % 30], ['drone-2', 71 - (t / 11) % 30], ['drone-3', 64 - (t / 7) % 30], ['rover-1', 49]].map(([n, b], i) => (
          <g key={n as string} transform={`translate(${MAPW + 14} ${98 + i * 22})`}>
            <text x="0" y="0" fontFamily="var(--font-mono)" fontSize="9.5" fill="var(--text)">{n}</text>
            <rect x="58" y="-7" width="62" height="6" rx="3" fill="var(--border)" />
            <rect x="58" y="-7" width={(62 * (b as number)) / 100} height="6" rx="3" fill={(b as number) < 30 ? 'var(--warn)' : 'var(--accent)'} />
          </g>))}
        <g transform={`translate(${MAPW + 14} 190)`} opacity={inZone ? 1 : 0.35}>
          <rect width="132" height="36" rx="4" fill="var(--panel)" stroke={inZone ? 'var(--warn)' : 'var(--border)'} />
          <text x="8" y="14" fontFamily="var(--font-mono)" fontSize="8.5" fill={inZone ? 'var(--warn)' : 'var(--muted)'}>{inZone ? 'GEOFENCE ALERT' : 'NO ACTIVE ALERTS'}</text>
          <text x="8" y="28" fontSize="9.5" fill="var(--text)">{inZone ? 'rover-1 entered Zone A' : 'all devices nominal'}</text>
        </g>
        <text x={MAPW + 14} y="250" fontFamily="var(--font-mono)" fontSize="8.5" letterSpacing="1" fill="var(--muted)">TEMPERATURE °C</text>
        <polyline points={spark.map((v, i) => `${MAPW + 14 + i * 5.6} ${310 - v * 1.6}`).join(' ')} fill="none" stroke="var(--viz-1)" strokeWidth="1.8" />
      </svg>
    </figure>
  );
}

/** The event lifecycle as a proportional timeline. */
function Lifecycle() {
  const parts: [string, string, number, string][] = [
    ['Reserve', 'Pick dates and devices', 10, 'var(--muted)'],
    ['Preflight', 'Connect and test, up to 7 days', 22, 'var(--brass)'],
    ['Live', 'Up to 3 days of operation', 36, 'var(--accent)'],
    ['Analyse', '48 h for playback and exports', 20, 'var(--violet)'],
    ['Destroyed', 'Signed deletion receipt', 12, 'var(--danger)'],
  ];
  return (
    <ol className="lp2-life">
      {parts.map(([name, desc, w, color], i) => (
        <li key={name} style={{ flexGrow: w, ['--c' as any]: color }}>
          <span className="lp2-life-bar" />
          <span className="lp2-life-n">0{i + 1}</span>
          <strong>{name}</strong>
          <span className="lp2-life-d">{desc}</span>
        </li>))}
    </ol>
  );
}

/** Small live dashboard: throughput sparkline, alert feed, battery gauges and a distribution. */
function MiniDashboard() {
  const ref = useRef<HTMLDivElement>(null);
  const t = useClock(ref);
  const series = Array.from({ length: 40 }, (_, i) => 50 + 22 * Math.sin((t * 1.2 + i) / 4) + 10 * Math.sin((t * 0.7 + i) / 1.7));
  const max = 90;
  const alerts = [['warning', 'drone-3 battery 24 %'], ['info', 'buoy-7 back online'], ['critical', 'rover-2 left the survey area'], ['warning', 'station-4 PM2.5 above 35'], ['info', 'drone-1 entered sector C']];
  const shift = Math.floor(t / 3) % alerts.length;
  const feed = [0, 1, 2, 3].map((k) => alerts[(shift + k) % alerts.length]);
  const bins = Array.from({ length: 12 }, (_, i) => 8 + 40 * Math.exp(-((i - 5.5) ** 2) / 8) + 4 * Math.sin(t / 2 + i));
  return (
    <div className="lp2-dash" ref={ref} aria-label="Illustration of live dashboard widgets with simulated values">
      <div className="lp2-tile wide">
        <span className="lp2-tile-k">Readings per second</span>
        <strong className="lp2-tile-v">{Math.round(series[series.length - 1])}</strong>
        <svg viewBox="0 0 400 90" preserveAspectRatio="none" aria-hidden="true">
          <polygon points={`0,90 ${series.map((v, i) => `${(i / (series.length - 1)) * 400},${90 - (v / max) * 80}`).join(' ')} 400,90`} fill="var(--viz-1)" fillOpacity=".12" />
          <polyline points={series.map((v, i) => `${(i / (series.length - 1)) * 400},${90 - (v / max) * 80}`).join(' ')} fill="none" stroke="var(--viz-1)" strokeWidth="2" vectorEffect="non-scaling-stroke" />
        </svg>
      </div>
      <div className="lp2-tile">
        <span className="lp2-tile-k">Alerts</span>
        <ul className="lp2-feed">{feed.map(([sev, msg], k) => <li key={msg} className={sev}><span>{sev}</span>{msg}</li>)}</ul>
      </div>
      <div className="lp2-tile">
        <span className="lp2-tile-k">Battery</span>
        <div className="lp2-gauges">{[0, 1, 2, 3].map((i) => {
          const v = Math.round(92 - i * 17 - ((t * (1 + i * 0.4)) % 20));
          return <div key={i} className="lp2-gauge"><svg viewBox="0 0 36 36" aria-hidden="true"><circle cx="18" cy="18" r="15" fill="none" stroke="var(--border)" strokeWidth="4" />
            <circle cx="18" cy="18" r="15" fill="none" stroke={v < 30 ? 'var(--warn)' : 'var(--accent)'} strokeWidth="4" strokeDasharray={`${(v / 100) * 94.2} 94.2`} transform="rotate(-90 18 18)" strokeLinecap="round" /></svg>
            <span>{v}%</span></div>;
        })}</div>
      </div>
      <div className="lp2-tile">
        <span className="lp2-tile-k">Temperature distribution</span>
        <svg viewBox="0 0 240 80" aria-hidden="true">{bins.map((v, i) => <rect key={i} x={i * 20 + 2} y={80 - v * 1.4} width="16" height={v * 1.4} rx="3" fill="var(--viz-1)" fillOpacity={0.45 + (v / 60) * 0.5} />)}</svg>
      </div>
    </div>
  );
}
