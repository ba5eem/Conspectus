import { A, Adr, Cards, DataTable, Note, REPO, Section, SitePage, Toc } from '../Site';

type Tech = { name: string; role: string; why: string; alt: string; adr?: string };

const LAYERS: { id: string; title: string; intro: string; items: Tech[] }[] = [
  { id: 'runtime', title: 'Runtime and language', intro: 'One language across the API, orchestrator, workers, simulator, SDK and web app keeps the codebase approachable for a small team.', items: [
    { name: 'TypeScript on Node.js 24', role: 'Every service', why: 'Node 24 runs TypeScript directly with type stripping: no transpile step for services, while tsc still checks types in CI.', alt: 'A compiled build step (tsc, esbuild) or tsx at runtime.', adr: '0005' },
    { name: 'One application image', role: 'API, orchestrator, workers, tests', why: 'One set of layers on disk serves every Node service with different commands; a separate runtime target drops dev dependencies for production.', alt: 'One image per service.', adr: '0005' },
    { name: 'Zod', role: 'Validation', why: 'Request bodies, imports and feedback diagnostics are validated against strict schemas at every untrusted boundary.', alt: 'Hand-written checks; JSON Schema with a separate validator.' },
  ] },
  { id: 'backend', title: 'Backend and ingestion', intro: 'A single API process serves the web app, the control plane and every ingestion protocol, all through one ingestion core.', items: [
    { name: 'Fastify', role: 'HTTP API, WebSocket, static app', why: 'Fast, schema-friendly, with first-party cookie, static and WebSocket plugins; one process instead of an API plus a separate web server.', alt: 'Express; a separate Next.js server.', adr: '0004' },
    { name: 'Aedes (embedded MQTT)', role: 'MQTT 3.1.1 over TLS', why: 'Its publish hook runs before PUBACK, so a QoS 1 acknowledgement can wait for the database commit. Device auth reuses the event database token lookup.', alt: 'Eclipse Mosquitto plus a bridge: PUBACK on receipt, second credential store.', adr: '0008' },
    { name: '@fastify/websocket', role: 'Device ingestion and live push', why: 'Ordered acknowledgements for pipelined frames, and the same socket stack for dashboards.', alt: 'Server-Sent Events for dashboards (simpler, but a second mechanism).', adr: '0009' },
    { name: 'LoRaWAN webhook adapters', role: 'The Things Stack, ChirpStack', why: 'Pure, shared adapters map network-server webhooks into the same pipeline; no user-supplied decoder code ever runs.', alt: 'Running a LoRaWAN network server ourselves.', adr: '0016' },
  ] },
  { id: 'data', title: 'Data and storage', intro: 'Research data lives in a database that exists only for its event.', items: [
    { name: 'PostgreSQL 17 + PostGIS 3', role: 'One database container per event; the control plane', why: 'Spatial queries (geofences, distance, coverage), strong transactions for commit-before-ack, read-only snapshots for analytics. Tuned small: about 112 MiB idle per event.', alt: 'A time-series database; a shared server with a database per event (measured, not needed).', adr: '0007' },
    { name: 'Own multi-arch PostGIS image', role: 'Event and control databases', why: 'The upstream image was amd64-only; building our own avoids emulation on Apple Silicon and serves both roles.', alt: 'Emulated amd64 images.', adr: '0005' },
    { name: 'postgres.js', role: 'Database client', why: 'Tagged-template queries are parameterized by construction; per-event pools are attached and detached as events come and go.', alt: 'An ORM.' },
    { name: 'Valkey 8', role: 'Rate limits, wake-ups', why: 'The BSD-licensed fork of Redis: small, holds counters and coordination keys only, never research data.', alt: 'Redis (license change); rate limits in Postgres.' },
    { name: 'Parquet, JSON Lines, CSV, GeoJSON', role: 'Exports and archive', why: 'Open formats researchers already use, streamed from a server-side cursor into a checksummed zip so memory stays flat as data grows.', alt: 'Native Excel (removed by owner decision; spreadsheet tools open the CSV).', adr: '0015' },
  ] },
  { id: 'frontend', title: 'Web application', intro: 'A lean single-page app, built at image-build time and served as static files by the API.', items: [
    { name: 'React 19 + Vite', role: 'Single-page app', why: 'No extra runtime container: the built app is static files. An estimated 300+ MB of memory saved compared with a Next.js server.', alt: 'Next.js with server rendering.', adr: '0004' },
    { name: 'MapLibre GL + OpenFreeMap', role: 'Live operating picture', why: 'Open-source WebGL maps with free, keyless basemaps; satellite and terrain are optional providers configured by the operator, never required.', alt: 'Mapbox GL or Google Maps (proprietary, need API keys).', adr: '0030' },
    { name: 'Plain CSS design tokens', role: 'Design system', why: 'Light and dark themes from one token set, no CSS build tooling, IBM Plex fonts served by the app itself.', alt: 'Tailwind and a component library.', adr: '0032' },
    { name: 'Dependency-free SVG charts', role: 'Analytics, reports', why: 'The same chart builders render in the browser and in PDF reports; output is escaped and tested.', alt: 'A charting library per surface.' },
  ] },
  { id: 'infra', title: 'Infrastructure and operations', intro: 'Small, boring, inspectable infrastructure that fits a single affordable server.', items: [
    { name: 'Docker and Docker Compose', role: 'Everything, in development and production', why: 'Containers are the isolation unit for events and the only way anything runs, from tests to production.', alt: 'Kubernetes (see tradeoffs below).', adr: '0001' },
    { name: 'Purpose-built orchestrator', role: 'Event lifecycle', why: 'Compare-and-set state transitions with leases and reconciliation, using dockerode; allowlisted images and deterministic names only.', alt: 'Kubernetes operators; Nomad.', adr: '0002' },
    { name: 'Traefik v3', role: 'TLS, routing, MQTTS', why: 'File provider only, so it never needs the Docker socket; one wildcard certificate via DNS-01 means new events need no proxy, DNS or certificate change.', alt: 'nginx; Caddy; Traefik with the Docker provider.', adr: '0011' },
    { name: 'Terraform and Ansible', role: 'DigitalOcean resources, host hardening', why: 'Infrastructure described as code and reviewed as plans; Ansible prepares the host (users, firewall, SSH, Docker, backups).', alt: 'Manual console setup.', adr: '0038' },
    { name: 'Prometheus and Grafana', role: 'Optional monitoring', why: 'Behind a profile and bound to loopback; a dependency-free metrics registry whose labels never carry event IDs, emails or payload values.', alt: 'A hosted monitoring service.', adr: '0025' },
    { name: 'pdfkit', role: 'PDF research reports', why: 'Rendered inside the event worker within its memory limit.', alt: 'Headless Chromium: 1–2 GB image and hundreds of MiB per render.', adr: '0014' },
  ] },
  { id: 'quality', title: 'Testing and security tooling', intro: 'Claims are backed by tests that run in containers, locally and in CI.', items: [
    { name: 'Vitest', role: 'Unit, integration, lifecycle', why: 'Runs against the real stack (API, databases, Docker), including lifecycle tests that check Docker resources are created and removed.', alt: 'Mock-heavy tests.' },
    { name: 'Playwright + axe', role: 'Browser and accessibility tests', why: 'End-to-end flows, visual review at three sizes in both themes, and WCAG checks that fail on serious violations.', alt: 'Manual browser checks only.' },
    { name: 'k6', role: 'Benchmarks', why: 'Open arrival-rate load through the real proxy; every capacity default comes from its results.', alt: 'Guessed limits.', adr: '0033' },
    { name: 'gitleaks, Trivy, CycloneDX', role: 'Supply chain', why: 'Secret scanning on every change, image vulnerability scans and a software bill of materials.', alt: 'Ad-hoc review.', adr: '0036' },
  ] },
];

export function TechnologyPage({ signedIn }: { signedIn?: boolean }) {
  return (
    <SitePage path="/technology" signedIn={signedIn} eyebrow="Technology" title="Chosen for a small server and a long life."
      lede={<p>Conspectus runs a complete research platform, plus an isolated database per event, on a single 1 vCPU / 2 GiB server. Every technology below earned its place against that budget, and the reasoning is recorded in an architecture decision record you can read.</p>}>
      <Toc items={[...LAYERS.map((l) => [l.id, l.title] as [string, string]), ['tradeoffs', 'Tradeoffs'], ['scaling', 'Future scalability']]} />
      {LAYERS.map((l, i) => (
        <Section key={l.id} id={l.id} kicker={String(i + 1).padStart(2, '0')} title={l.title} band={i % 2 === 1}>
          <p className="site-prose">{l.intro}</p>
          <div className="site-tech">
            {l.items.map((t) => (
              <article key={t.name} className="site-card">
                <header><h3>{t.name}</h3><span className="badge">{t.role}</span></header>
                <p>{t.why}</p>
                <p className="small muted"><strong>Considered instead:</strong> {t.alt}{t.adr && <> · <Adr n={t.adr} /></>}</p>
              </article>
            ))}
          </div>
        </Section>
      ))}

      <Section id="tradeoffs" kicker="07" title="Architectural tradeoffs">
        <DataTable head={['Question', 'Choice', 'What it costs', 'What it buys']} rows={[
          ['Why not Kubernetes?', 'Compose plus a purpose-built orchestrator', 'No built-in multi-host scheduling', 'Per-event isolation and verified teardown on one small server, with memory left for the events themselves'],
          ['Why a container per event?', 'Dedicated PostGIS, worker, network, volume', 'About 145 MiB idle per event', 'Isolation by construction and deletion you can verify resource by resource'],
          ['Why embed the MQTT broker?', 'Aedes inside the API', 'MQTT shares a process with HTTP', 'An acknowledgement that means the data is stored; one credential store'],
          ['Why snapshots, not deltas, for live push?', 'Throttled full snapshots', 'Larger frames', 'No ordering or resync logic; a snapshot is a few kB at tens of devices'],
          ['Why one server?', 'Single Droplet, one research event plus demo', 'Limited concurrency; single point of failure', 'A small server sized from measured memory, resizable for larger events'],
        ]} />
      </Section>

      <Section id="efficiency" kicker="08" title="Resource efficiency, maintainability, portability" band>
        <Cards items={[
          ['Resource efficiency', <>Control plane idle at about 165 MiB (API 57, orchestrator 50, Postgres 27, Traefik 20, Valkey 10), measured locally. See <A to="/benchmarks">benchmarks</A>.</>],
          ['Maintainability', <>39 decision records, a written threat model, tests that run the real stack, and small, auditable components (the metrics registry is about 150 lines).</>],
          ['Portability', <>Anything with Docker runs it: the same compose files and images on an Apple Silicon laptop and an x86_64 server. Infrastructure code targets DigitalOcean; nothing in the application depends on it.</>],
        ]} />
      </Section>

      <Section id="scaling" kicker="09" title="Future scalability">
        <div className="site-prose">
          <p>The capacity target today is deliberately small: one research event plus the public demo in production. The architecture leaves clear paths when demand grows:</p>
          <ul>
            <li><strong>More events per host:</strong> a CPU and memory resize of the server, with limits already measured per event.</li>
            <li><strong>More hosts:</strong> the orchestrator already works from desired state, so it would gain a placement step to put event stacks on a pool of hosts.</li>
            <li><strong>A managed database</strong> under the control plane, and a queue in front of event databases to absorb bursts.</li>
            <li><strong>Ingestion as its own service:</strong> the MQTT and WebSocket modules are self-contained and can move into a separate container attached to event networks.</li>
          </ul>
        </div>
        <Note title="Everything is open">Source, decisions and dependency licenses: <a href={REPO} rel="noreferrer">GitHub</a> · <a href={`${REPO}/blob/main/THIRD_PARTY_LICENSES.md`} rel="noreferrer">third-party licenses</a>.</Note>
      </Section>
    </SitePage>
  );
}
