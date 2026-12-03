import { A, Adr, Cards, DataTable, Note, REPO, Section, SitePage, Stats, Toc } from '../Site';
import { ArchitectureDiagram, CapacityTimeline, DeploymentDiagram, Figure, IngestionFlow, IsolationDiagram, LifecycleDiagram } from '../Diagrams';

const TOC: [string, string][] = [
  ['architecture', 'Architecture'], ['containers', 'Containerized infrastructure'], ['lifecycle', 'Provisioning and destruction'],
  ['isolation', 'Event isolation'], ['ingestion', 'Ingestion'], ['offline', 'Acknowledgement and buffering'], ['realtime', 'Real-time map'],
  ['research', 'Analytics and playback'], ['capacity', 'Capacity'], ['security', 'Security'], ['deployment', 'Deployment'], ['challenges', 'Challenges'], ['decisions', 'Decisions'],
];

export function EngineeringPage({ signedIn }: { signedIn?: boolean }) {
  return (
    <SitePage path="/engineering" signedIn={signedIn} eyebrow="Engineering" title="Disposable infrastructure, built to be trusted."
      lede={<p>Every Conspectus event gets its own database container, worker, private network, volume and credentials, created on schedule and destroyed with proof. This page explains how that works, what was hard, and the decisions behind it. Every claim links to code, tests or an architecture decision record in the <a href={REPO} rel="noreferrer">public repository</a>.</p>}
      aside={<Stats items={[['39', 'ADRs'], ['277', 'Tests in the main suite'], ['4', 'Ingestion protocols'], ['0', 'Shared event databases']]} />}>
      <Toc items={TOC} />

      <Section id="architecture" kicker="01" title="System architecture and service boundaries">
        <Figure wide caption="One Docker host. Traefik is the only published entry point. The API serves the app and all ingestion; the orchestrator is the only process allowed to talk to Docker; each event runs on an internal network with no internet egress.">
          <ArchitectureDiagram />
        </Figure>
        <div className="lp-split">
          <div className="site-prose">
            <p>The system is split into a <strong>control plane</strong> (accounts, schedules, capacity, encrypted credentials, receipts) and short-lived <strong>event data planes</strong> (one PostGIS database and one worker per event).</p>
            <p>The most important boundary: <strong>the API never talks to Docker.</strong> It records desired state in the control database. A separate orchestrator, the only service with the Docker socket, moves events through their lifecycle and creates or destroys their stacks. The internet-facing service therefore cannot be used to reach the container runtime, and work survives restarts (<Adr n="0002" />).</p>
          </div>
          <DataTable head={['Service', 'Responsibility']} rows={[
            ['Traefik', 'TLS termination, wildcard certificate, HTTP, WebSocket and MQTTS routing'],
            ['API (Fastify)', 'REST and WebSocket ingestion, embedded MQTT broker, live push, control-plane API, serves the web app'],
            ['Orchestrator', 'Lifecycle state machine, provisioning, teardown, reconciliation'],
            ['Event worker', 'Normalization, alert engine, analytics, PDF reports, archives (one per event)'],
            ['Event PostGIS', 'All research data of one event (one per event)'],
            ['Control Postgres · Valkey', 'Accounts, events, receipts · rate limits and wake-ups'],
          ]} />
        </div>
      </Section>

      <Section id="containers" kicker="02" title="Containerized infrastructure" band>
        <div className="site-prose">
          <p>Everything runs in containers, including dependency installs, builds, migrations and the test suites; nothing is installed on the developer's machine (<Adr n="0001" />). One application image runs the API, orchestrator, workers, simulator and tests with different commands, and TypeScript runs directly on Node 24 with type stripping, so services have no build step (<Adr n="0005" />). Upstream PostGIS images were amd64-only, so Conspectus builds its own multi-arch PostGIS image.</p>
        </div>
        <Cards items={[
          ['Lean by default', 'The development stack had to fit Docker capped at 4 GB on an 8 GB laptop. Heavy tools (browser tests, load tests, monitoring) sit behind Compose profiles.'],
          ['Production runtime image', 'Production dependencies only, package managers removed, non-root, read-only where possible. Trivy reported 24 high or critical findings on the first scan and 0 after hardening (ADR 0036).'],
          ['Resource limits everywhere', 'Every container has memory, CPU and process limits, so one event cannot starve another or the control plane.'],
        ]} />
      </Section>

      <Section id="lifecycle" kicker="03" title="Automated event provisioning and destruction">
        <Figure wide caption="Transitions are compare-and-set updates guarded by leases, so a restarted or duplicated orchestrator can't provision twice or resurrect a destroyed event.">
          <LifecycleDiagram />
        </Figure>
        <div className="lp-split">
          <div className="site-prose">
            <h3>Provisioning</h3>
            <p>At the start of preflight the orchestrator creates the event's internal network and volume, starts PostGIS with generated credentials, waits for it to be healthy, starts the worker (which runs the event's migrations) and attaches the API to the event network. Typical time on the development machine: <strong>1.5–3.7 s</strong>, down from 4.9 s after removing polling latency and starting the worker in parallel (<Adr n="0033" />).</p>
            <h3>Destruction</h3>
            <p>At expiry, or when the owner asks, the orchestrator removes the worker, database container, volume and network, then <strong>checks that each one is really gone</strong> before it signs an Ed25519 receipt listing those checks. Teardown takes 0.3–2.9 s locally.</p>
          </div>
          <div className="site-prose">
            <h3>Reconciliation</h3>
            <p>All event resources carry labels. A reconcile loop compares what exists in Docker with what the control database says should exist, and removes anything no live event owns. A crash in the middle of provisioning or teardown is repaired rather than leaked.</p>
            <h3>Honest receipts</h3>
            <p>The receipt proves what the platform removed and verified; it does not claim forensic erasure of disk blocks, and says so. Receipts can be verified offline with the published public key.</p>
          </div>
        </div>
      </Section>

      <Section id="isolation" kicker="04" title="Dedicated event databases and isolated networks" band>
        <Figure caption="Event networks are Docker internal networks: no internet egress, no route to each other. Device tokens live hashed in the event's own database, so a token can only ever authenticate against one event.">
          <IsolationDiagram />
        </Figure>
        <div className="site-prose">
          <p>The specification allowed a cheaper fallback: one shared PostGIS server with a database per event. Measurement settled it early: an event stack costs about 145 MiB idle (database ~112 MiB, worker ~30 MiB), so dedicated containers fit and the fallback wasn't needed (<Adr n="0007" />). Deletion became simple and verifiable, and an automated isolation test tries to reach one event from another, by API, by token and by network.</p>
        </div>
      </Section>

      <Section id="ingestion" kicker="05" title="Multi-protocol telemetry ingestion">
        <Figure wide caption="Every protocol calls the same ingestion core. The acknowledgement is sent only after the event database committed the batch; positions, alerts and the live push follow from the committed data.">
          <IngestionFlow />
        </Figure>
        <DataTable head={['Protocol', 'Endpoint', 'Acknowledgement', 'Decision']} rows={[
          ['HTTPS REST', 'POST /api/v1/telemetry (1–500 messages)', 'HTTP 200 with per-message results, after commit', <Adr n="0003" />],
          ['WebSocket', 'wss://<event>/api/v1/ws', 'ack frame after commit, in order per connection', <Adr n="0009" />],
          ['MQTT over TLS', 'mqtts://<event>:8883, QoS 1', 'PUBACK only after commit; results on an ack topic', <Adr n="0008" />],
          ['LoRaWAN', 'The Things Stack v3 and ChirpStack v4 webhooks', 'HTTP 200 after commit', <Adr n="0016" />],
        ]} />
        <div className="site-prose">
          <p>Why an embedded MQTT broker instead of Mosquitto? A standalone broker sends PUBACK as soon as it holds the message, which says nothing about persistence, and would need a second credential store kept in sync with every event database. Embedding Aedes in the API lets the publish hook await the database commit, so for QoS 1 the transport acknowledgement means the data is stored, at a cost of about 10 MiB and no new container.</p>
        </div>
      </Section>

      <Section id="offline" kicker="06" title="Durable acknowledgement and offline buffering" band>
        <Cards items={[
          ['Idempotent by message ID', '(device, message_id) is unique. A device that never saw its acknowledgement resends; the duplicate is reported as such and stored once.'],
          ['Out of order is normal', 'Readings are placed by measurement time, not arrival time. Delayed data never raises a current alarm.'],
          ['SDK buffering', 'The Python SDK buffers to SQLite and the JavaScript SDK to a file or localStorage, with exponential backoff that honours Retry-After.'],
          ['Measured under a reconnect storm', '100 WebSocket devices offline for 60 s then flushing at once: 11,800 of 11,800 readings stored, 0 server errors (local).'],
        ]} cols={2} />
      </Section>

      <Section id="realtime" kicker="07" title="Real-time geospatial visualization">
        <div className="lp-split">
          <div className="site-prose">
            <p>The map is MapLibre GL with OpenFreeMap basemaps, clustering, trails, 3D altitude, geofence drawing and KML or GeoJSON overlays. Live updates use a signal from inside the event database: statement-level triggers call <code>NOTIFY</code>, the API listens only while a dashboard is open and pushes a snapshot over a WebSocket (<Adr n="0010" />).</p>
            <p>The worker never gets network access to the control plane; a Redis pub/sub design was rejected for exactly that reason. Snapshots are throttled to at most one per second per event, which took the browser map from 20 to 36 frames per second with 100 live devices (<Adr n="0034" />).</p>
          </div>
          <Stats items={[['213 ms', 'Dashboard latency p95', 'reading timestamp to snapshot, 100 devices at 1 s, 20 dashboards (local)'], ['36 fps', 'Map with 100 live devices', 'software WebGL in headless Chromium, a pessimistic floor'], ['≤ 1/s', 'Snapshots per event', 'throttled push']]} />
        </div>
      </Section>

      <Section id="research" kicker="08" title="Research analytics and historical playback" band>
        <div className="site-prose">
          <p>Playback scrubs through the whole experiment with trails, device filters and comparison tables, from a bounded history API (<Adr n="0012" />). Analytics run in the event worker inside one read-only snapshot and report availability, gaps, distance, derived speed, zone time, field statistics and outliers, each with its method and limitations (<Adr n="0013" />). PDF reports (<Adr n="0014" />) and a complete archive with SHA-256 manifest (<Adr n="0015" />) are built in the background, one heavy job at a time, so ingestion is unaffected.</p>
        </div>
        <Stats items={[['2.59 M', 'Readings in a full free-tier event', '100 devices × 72 h at 10 s'], ['60 s', 'Analytics on that event'], ['530 s', 'Complete archive, 217 MiB'], ['37 ms', 'Ingestion p99 meanwhile']]} />
        <p className="small muted">Local development machine, live ingestion running throughout. Details on the <A to="/benchmarks">benchmarks page</A>.</p>
      </Section>

      <Section id="capacity" kicker="09" title="Resource-aware capacity management">
        <Figure caption="Admission reserves capacity for an event's whole lifecycle window. Overlapping requests get alternatives or a waiting-list offer, never a silent reduction of someone else's reservation.">
          <CapacityTimeline />
        </Figure>
        <div className="site-prose">
          <p>Each event has a reserved ingestion rate derived from its own reservation, opportunistic headroom while the platform has spare capacity, and protection thresholds: a growing processing backlog holds an event to its reserved rate, and very low host disk pauses ingestion with <code>503</code> and <code>Retry-After</code> so devices keep buffering (<Adr n="0031" />). Every default was set from benchmark results (<Adr n="0033" />). Production runs one research event plus the public demo on a 1 vCPU / 2 GiB server, sized from measured memory (<Adr n="0038" />).</p>
        </div>
      </Section>

      <Section id="security" kicker="10" title="Security and event isolation" band>
        <div className="site-prose">
          <p>Passwordless sign-in with hashed single-use codes, hashed session and device tokens, encrypted event database credentials, a single server-side access check on every event route, TLS on every external protocol, and a threat model with an adversarial test suite (<Adr n="0036" />). The plain-language version is on the <A to="/security">security page</A>.</p>
        </div>
      </Section>

      <Section id="deployment" kicker="11" title="Production deployment">
        <Figure caption="Only the subdomain is delegated to DigitalOcean DNS; a wildcard certificate means creating an event needs no DNS record, route or certificate. Research data is never included in backups.">
          <DeploymentDiagram />
        </Figure>
      </Section>

      <Section id="challenges" kicker="12" title="Engineering challenges and how they were solved" band>
        <div className="site-challenges">
          {CHALLENGES.map(([t, problem, fix]) => (
            <article key={t} className="site-card">
              <h3>{t}</h3>
              <p><span className="site-tag">Problem</span>{problem}</p>
              <p><span className="site-tag ok">Fix</span>{fix}</p>
            </article>
          ))}
        </div>
      </Section>

      <Section id="decisions" kicker="13" title="Significant technical decisions">
        <DataTable head={['Decision', 'Instead of', 'Why', 'Record']} rows={[
          ['Container stack per event', 'Shared database server', 'Isolation and verifiable deletion; measured to fit', <Adr n="0007" />],
          ['Orchestrator owns Docker', 'API creates containers', 'Internet-facing code never reaches the socket', <Adr n="0002" />],
          ['Embedded Aedes broker', 'Mosquitto plus bridge', 'PUBACK means committed; one credential store', <Adr n="0008" />],
          ['Database NOTIFY for live push', 'Polling or Redis pub/sub', 'No new network path out of an event', <Adr n="0010" />],
          ['Wildcard certificate, host routing in the API', 'Per-event routes and certificates', 'Events need no DNS or certificate changes', <Adr n="0011" />],
          ['Vite + React SPA served by the API', 'Next.js', 'Saves an estimated 300+ MB of memory', <Adr n="0004" />],
          ['Single Droplet, one event plus demo', 'Larger VM or Kubernetes', 'Measured fit at about $16 a month', <Adr n="0038" />],
        ]} />
        <Note title="Read the source">Architecture: <a href={`${REPO}/blob/main/ARCHITECTURE.md`} rel="noreferrer">ARCHITECTURE.md</a> · all decisions: <a href={`${REPO}/tree/main/docs/adr`} rel="noreferrer">docs/adr</a> · the story, including what went wrong: <a href={`${REPO}/blob/main/docs/CASE-STUDY.md`} rel="noreferrer">case study</a>.</Note>
      </Section>
    </SitePage>
  );
}

const CHALLENGES: [string, string, string][] = [
  ['Slow provisioning that longer timeouts hid', 'Lifecycle tests sometimes took 30–83 s to provision instead of 4–7 s, and the first reaction was to raise timeouts.', 'Controlled trials under CPU, memory, ingestion and disk load showed provisioning is disk-bound: two fsync-heavy writers pushed initdb alone to 17 s. Fixing the parts in our control took typical provisioning from 4.9 s to 1.5–3.7 s; the rest is documented as a property of the host disk.'],
  ['A full-size event broke the background jobs', 'Analytics, reports and archives on a 2.59 M-reading event failed with out-of-memory kills and a call-stack overflow.', 'Structural fixes, same memory limits: short-lived connections per heavy job, one heavy job at a time, a streaming convex hull in the worker, a point budget for report figures, and an index so exports never sort.'],
  ['Playback starved ingestion', 'Opening Playback on a full event timed out, and readers competing for the same pool caused ingestion timeouts.', 'Separate ingest and read pools, one heavy history query per event, a cached accepted count and a new index: ingestion stayed at 7.5 / 26 / 45 ms (p50 / p95 / p99) with five Playback users.'],
  ['A crash found by the adversarial suite', 'A JSON payload nested about 20,000 levels deep crashed the API while storing the rejected message: a 500 instead of a 400, on every protocol.', 'An iterative depth check refuses anything nested more than 32 levels on every protocol, and such bodies are never stored.'],
  ['Wildcard certificate only on the real server', 'Locally, every check passed with a static certificate; on the server only the apex certificate was issued, so every event subdomain was refused.', 'Routers now list their domains explicitly, and the DNS-01 propagation check was replaced with a fixed delay after it kept missing the second TXT value.'],
];
