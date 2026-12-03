import { A, Cards, CYCLEBYTE, GITHUB, LINKEDIN, Note, PORTFOLIO, REPO, Section, SitePage, Stats } from '../Site';
import { LifecycleDiagram, Figure } from '../Diagrams';

/* ------------------------------------------------------------------ About */

export function AboutPage({ signedIn }: { signedIn?: boolean }) {
  return (
    <SitePage path="/about" signedIn={signedIn} eyebrow="About Conspectus" title="A common operating picture for every field experiment, without the infrastructure."
      lede={<p>Conspectus gives researchers a temporary, isolated environment for an IoT field study: a live map of every device, their telemetry, alerts, playback, analysis and a complete export. When the study ends, the environment is destroyed and the researcher receives a signed receipt.</p>}>
      <Section id="origin" title="Where it comes from">
        <div className="site-prose">
          <p>The idea comes from working alongside university researchers. Again and again, a research team needed a <strong>common operating picture</strong> (one shared, live view of GPS-enabled devices, their telemetry and their geofences) for a field experiment that lasted a few days.</p>
          <p>Each time, that picture was built from scratch: a database to provision, a broker to configure, a map to wire up, credentials to hand out, an export script to write, hosting to pay for and maintain. The experiment was over in a week; the engineering effort was not, and the server holding research data often outlived the project that needed it.</p>
          <p>Conspectus turns that recurring one-off project into a product. A researcher books an event; Conspectus builds the environment on schedule, runs it for the experiment, hands back the data in open formats, and removes it afterwards.</p>
        </div>
      </Section>

      <Section id="problem" title="The infrastructure problem it removes" band>
        <Cards items={[
          ['Weeks of setup for days of data', 'Databases, brokers, TLS certificates, dashboards and device credentials are rebuilt for each study, usually by the researchers themselves or a borrowed developer.'],
          ['Infrastructure nobody owns afterwards', 'Temporary servers are forgotten and keep running, holding research data with no one patching them.'],
          ['Data that is hard to get out', 'Ad-hoc systems rarely produce a complete, documented export, and reproducing an analysis later is guesswork.'],
          ['Unclear deletion', 'When a project ends, it is hard to say what was deleted, where, and when.'],
        ]} cols={2} />
      </Section>

      <Section id="how" title="How Conspectus answers it">
        <Figure caption="Every event moves through the same lifecycle. Capacity is reserved for the whole window, and destruction is verified step by step before the receipt is signed.">
          <LifecycleDiagram />
        </Figure>
        <Stats items={[
          ['1 event = 1 stack', 'Isolation', 'own database, worker, network, volume and credentials'],
          ['4 protocols', 'Ingestion', 'HTTPS, WebSocket, MQTT over TLS, LoRaWAN webhooks'],
          ['Ack after commit', 'Reliability', 'an acknowledgement means the data is stored'],
          ['Signed receipt', 'Deletion', 'each removal verified, Ed25519-signed'],
        ]} />
      </Section>

      <Section id="mission" title="Mission and philosophy">
        <div className="lp-split">
          <div className="site-prose">
            <h3>Mission</h3>
            <p>Let any research team run a professional, trustworthy operating picture for a field experiment in minutes, and leave nothing behind when it is over.</p>
            <h3>Your devices. Your research. Your data.</h3>
            <p>Researchers bring their own hardware and firmware and define their own telemetry. Conspectus adapts to the experiment rather than the other way round, and everything collected can be exported in open formats with checksums.</p>
          </div>
          <ul className="site-principles">
            <li><strong>Temporary by design.</strong> An environment exists for the event window and no longer.</li>
            <li><strong>Isolated by construction.</strong> Events share no database, network or credentials.</li>
            <li><strong>Honest about limits.</strong> Analytics state their methods; receipts state exactly what was removed; benchmarks state where they were measured.</li>
            <li><strong>No lock-in.</strong> JSON Lines with original payloads, CSV, Parquet and GeoJSON, plus the source code under Apache-2.0.</li>
            <li><strong>No AI in the analysis.</strong> Conventional statistics with written methods and limitations.</li>
          </ul>
        </div>
      </Section>

      <Section id="product" title="A product, in a free public beta" band>
        <div className="site-prose">
          <p>Conspectus is a commercial research platform, currently offered as a free public beta on <A to="/pricing">clearly stated limits</A> (up to 100 devices, three days of live operation, 48 hours of analysis). The beta exists to learn what researchers need and what it costs to run. Paid plans with faster reporting, longer studies and institutional workspaces are planned and marked as coming soon; nothing is sold today.</p>
          <p>It is developed by <a href={CYCLEBYTE} rel="noreferrer">Cyclebyte</a>. The source code is public, so researchers and their institutions can review exactly how their data is handled.</p>
        </div>
      </Section>

      <Section id="vision" title="Where it is going">
        <Cards items={[
          ['Longer, larger studies', 'Faster reporting intervals, more devices and extended retention for paid tiers.'],
          ['Institutional workspaces', 'Shared templates, roles and budgets for labs and departments.'],
          ['More capacity', 'The orchestrator already works from desired state; placing event stacks across several hosts is the natural next step.'],
          ['Field-validated integrations', 'Hardware-validated firmware examples and live LoRaWAN network server testing.'],
        ]} cols={2} />
        <p className="small muted">These are plans, not commitments or dates.</p>
        <div className="hero-actions site-actions"><A to="/demo" className="button">Open the live demo</A><A to="/use-cases" className="button ghost">See use cases</A><A to="/engineering" className="button ghost">How it is built</A></div>
      </Section>
    </SitePage>
  );
}

/* ------------------------------------------------------------------- Hire */

const EVIDENCE: [string, string][] = [
  ['System architecture', 'Control plane and per-event data planes with a strict boundary: the internet-facing API never touches Docker; an orchestrator drives events from desired state.'],
  ['Backend and API development', 'Fastify API with REST, WebSocket and an embedded MQTT broker sharing one validated, idempotent ingestion core; OpenAPI per event.'],
  ['Distributed systems', 'Compare-and-set state transitions with leases, reconciliation of drift, commit-before-acknowledge and duplicate-safe retries across four protocols.'],
  ['Containerization', 'A database container, worker, internal network and volume per event, created and destroyed on schedule with every removal verified.'],
  ['DevOps and DevSecOps', 'Docker-only workflow, CI with secret scanning, Trivy image scans and an SBOM, an adversarial test suite, a written threat model.'],
  ['Cloud infrastructure and automation', 'Terraform for DigitalOcean, Ansible host hardening, DNS delegation, wildcard TLS via DNS-01, production compose with resource limits and backups.'],
  ['IoT systems', 'MQTT QoS 1 semantics, LoRaWAN (The Things Stack, ChirpStack, Cayenne LPP), device enrollment and QR provisioning, SDKs with offline buffering.'],
  ['Geospatial applications', 'PostGIS per event, MapLibre live maps, geofences with enter, exit and dwell alerts, KML and GeoJSON import, historical playback.'],
  ['Performance optimization', 'A k6 benchmark suite and a full 2.59 M-reading event that exposed out-of-memory failures, fixed structurally without raising limits.'],
  ['Full-stack development', 'React and Vite SPA with a design system, light and dark themes, accessibility checks and an installable app.'],
];

export function HirePage({ signedIn }: { signedIn?: boolean }) {
  return (
    <SitePage path="/hire" signedIn={signedIn} eyebrow="The developer behind Conspectus" title="Hire Baseem"
      lede={<p>I'm Baseem, the developer behind <a href={CYCLEBYTE} rel="noreferrer">Cyclebyte</a> and Conspectus. I work on backend systems, cloud infrastructure, DevOps and automation, and IoT. Conspectus is the most complete public example of how I design, build, test and operate a system.</p>}
      aside={<div className="site-hire-card">
        <p className="site-kicker">Open to</p>
        <ul><li>Full-time engineering roles</li><li>Consulting and contract work</li><li>Technical collaborations and research partnerships</li></ul>
        <div className="site-hire-links">
          <a className="button" href={LINKEDIN} rel="noreferrer">LinkedIn</a>
          <a className="button ghost" href={GITHUB} rel="noreferrer">GitHub</a>
          <a className="button ghost" href={PORTFOLIO} rel="noreferrer">baseem.dev</a>
        </div>
      </div>}>
      <Section id="background" title="Background">
        <div className="site-prose">
          <p>Conspectus grew out of my professional experience working with university researchers, who repeatedly needed temporary common operating pictures to track GPS-enabled devices and collect telemetry during field experiments. I've seen how much engineering a few days of data collection can take, and Conspectus is my answer to it.</p>
          <p>My public GitHub profile describes my focus as DevOps, cloud, automation and Node. Earlier public work includes IoT and civic hackathon projects, among them <a href="https://github.com/ba5eem/atthackathon" rel="noreferrer">an IoT app placed second for Best IoT App Overall</a> at the 2018 AT&amp;T Hackathon in Honolulu and <a href="https://github.com/ba5eem/MarineDebrisApp" rel="noreferrer">a marine debris app placed third</a> at Hack for the Sea 2018.</p>
        </div>
      </Section>

      <Section id="evidence" title="Capabilities, with the evidence" band>
        <p className="site-prose">Each capability below points at something that exists in the Conspectus repository and can be inspected.</p>
        <dl className="lp-caps">{EVIDENCE.map(([t, d]) => <div key={t}><dt>{t}</dt><dd>{d}</dd></div>)}</dl>
        <div className="hero-actions site-actions"><A to="/engineering" className="button">Engineering deep dive</A><A to="/benchmarks" className="button ghost">Measured results</A><a className="button ghost" href={`${REPO}/blob/main/docs/CASE-STUDY.md`} rel="noreferrer">Case study</a></div>
      </Section>

      <Section id="numbers" title="Conspectus by the numbers">
        <Stats items={[
          ['39', 'Architecture decision records', 'each significant decision written down'],
          ['277', 'Automated tests in the main suite', 'plus browser, SDK and monitoring suites'],
          ['18,001 / 18,001', 'Readings stored under load', '100 devices every second, 20 dashboards (local)'],
          ['1.5–3.7 s', 'Typical event provisioning', 'local development machine'],
        ]} />
        <p className="small muted">Counts are taken from the repository at the time of writing; measurements are labelled on the <A to="/benchmarks">benchmarks page</A>.</p>
      </Section>

      <Section id="ai" title="How it was built, honestly" band>
        <div className="site-prose">
          <p>Conspectus was built with <strong>Claude Code</strong>, an AI coding agent, doing most of the implementation. I did not write every line by hand, and I don't claim to.</p>
          <p>My role was the one that decides whether a system is any good: writing the specification and keeping its decisions current, setting the milestones and acceptance criteria, making the product and architecture calls, reviewing the work, insisting on evidence (nothing is called tested unless the test ran; every number says where it was measured), and doing everything that touches real infrastructure (the server, DNS, certificates and secrets). The agent worked under hard rules: everything in Docker, an ADR for every significant decision, a scope check before anything large, and no deployment, publishing or credentials without me.</p>
          <p>I think this is how a lot of software will be built, and directing an agent to production quality is a skill in itself. The <a href={`${REPO}/blob/main/docs/CASE-STUDY.md`} rel="noreferrer">case study</a> describes what worked and what needed care.</p>
        </div>
      </Section>

      <Section id="contact" title="Let's talk">
        <div className="site-prose">
          <p>If you're hiring for backend, platform, DevOps or IoT work, need help with infrastructure or a field-data system, or want to collaborate on research tooling, reach out on <a href={LINKEDIN} rel="noreferrer">LinkedIn</a>. More of my work is on <a href={GITHUB} rel="noreferrer">GitHub</a> and at <a href={PORTFOLIO} rel="noreferrer">baseem.dev</a>.</p>
        </div>
        <div className="hero-actions site-actions"><a className="button" href={LINKEDIN} rel="noreferrer">Contact me on LinkedIn</a><A to="/contact" className="button ghost">Other ways to get in touch</A></div>
      </Section>
    </SitePage>
  );
}

/* ---------------------------------------------------------------- Contact */

export function ContactPage({ signedIn }: { signedIn?: boolean }) {
  return (
    <SitePage path="/contact" signedIn={signedIn} eyebrow="Contact" title="Get in touch"
      lede={<p>Choose the channel that fits your question. Please don't send research data, device tokens or credentials through any of them.</p>}>
      <Section id="channels" title="Contact options">
        <div className="site-contact">
          <div className="site-card">
            <h3>Research inquiries</h3>
            <p>Planning a field study and wondering whether Conspectus fits? Try the <A to="/demo">live demo</A> and the <A to="/use-cases">use cases</A>, then ask through the feedback button inside the app (after signing in), or on LinkedIn.</p>
            <p><A to="/login">Sign in to send feedback</A></p>
          </div>
          <div className="site-card">
            <h3>Technical support</h3>
            <p>Start with the <A to="/docs">developer documentation</A> and its troubleshooting section. Signed-in researchers can report problems with the in-app feedback button, which can attach limited, previewed diagnostics. Bugs in the open-source code can be reported as GitHub issues.</p>
            <p><a href={`${REPO}/issues`} rel="noreferrer">GitHub issues</a></p>
          </div>
          <div className="site-card">
            <h3>Commercial partnerships</h3>
            <p>Institutions, labs and companies interested in dedicated capacity, integrations or future plans can reach out on LinkedIn.</p>
            <p><a href={LINKEDIN} rel="noreferrer">LinkedIn</a></p>
          </div>
          <div className="site-card">
            <h3>Professional opportunities</h3>
            <p>Roles, consulting and collaborations: see <A to="/hire">Hire Baseem</A>, or connect directly.</p>
            <p><a href={LINKEDIN} rel="noreferrer">LinkedIn</a> · <a href={GITHUB} rel="noreferrer">GitHub</a> · <a href={PORTFOLIO} rel="noreferrer">baseem.dev</a></p>
          </div>
          <div className="site-card">
            <h3>Security reports</h3>
            <p>Please report vulnerabilities privately through GitHub Security Advisories on the repository, not in public issues. See the <A to="/security">security page</A>.</p>
            <p><a href={`${REPO}/security/advisories/new`} rel="noreferrer">Report a vulnerability</a></p>
          </div>
          <div className="site-card">
            <h3>Service status</h3>
            <p>Is something down? The status page shows the current state and recent uptime of each service.</p>
            <p><A to="/status">Status page</A></p>
          </div>
        </div>
        <Note title="About response times">This is a free beta run by a small team. There is no support service level; replies are best effort.</Note>
      </Section>
    </SitePage>
  );
}
