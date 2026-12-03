import { A, Adr, BarChart, DataTable, Note, REPO, Section, SitePage, Stats, Toc } from '../Site';

/**
 * Every number on this page comes from TESTING.md and ADRs 0033–0035, measured on the development machine
 * unless labelled otherwise. Nothing here is a production measurement except the image build time.
 */
const TESTING = `${REPO}/blob/main/TESTING.md`;

export function BenchmarksPage({ signedIn }: { signedIn?: boolean }) {
  return (
    <SitePage path="/benchmarks" signedIn={signedIn} eyebrow="Benchmarks" title="Measured, not assumed."
      lede={<p>These results come from the benchmark and test suites in the repository. They were measured on a development laptop, <strong>not on the production server</strong>, and are labelled as such. They show how Conspectus behaves and how it improved; they are not a promise of production performance.</p>}>
      <Note kind="warn" title="Benchmark environment">
        <p><strong>Local development machine:</strong> Docker Desktop on an Apple Silicon Mac, Linux VM with 8 vCPU and 3.8 GiB of memory (Docker capped at 4 GB). Production is a single DigitalOcean server with 1 vCPU and 2 GiB, which is smaller; the production section below has a functional acceptance run on that server, and load benchmarks there are still to come. CPU is reported in cores used so it can be compared with a smaller budget. Raw tables and commands: <a href={TESTING} rel="noreferrer">TESTING.md</a>.</p>
      </Note>
      <Toc items={[['headline', 'Headline results'], ['ingestion', 'Ingestion'], ['memory', 'Memory'], ['provisioning', 'Provisioning'], ['scale', 'Full-size event'], ['playback', 'Playback and exports'], ['browser', 'Browser map'], ['method', 'Method and limitations']]} />

      <Section id="headline" title="Headline results">
        <Stats items={[
          ['18,001 / 18,001', 'Readings stored', '100 devices every second for 3 min, 20 live dashboards'],
          ['17 ms', 'Ingestion p99', 'same run; p50 1.7 ms'],
          ['213 ms', 'Dashboard latency p95', 'reading timestamp to live snapshot'],
          ['11,800 / 11,800', 'Reconnect storm', '100 WebSocket devices offline 60 s, then flush; 0 server errors'],
          ['~145 MiB', 'Memory per idle event stack', 'database ~112, worker ~30'],
          ['1.5–3.7 s', 'Typical provisioning', 'isolated stack, migrations and health checks included'],
        ]} />
      </Section>

      <Section id="ingestion" title="Ingestion latency and throughput" band>
        <p className="site-prose">k6 sends traffic through the reverse proxy with an open arrival-rate model; each workload creates an event with a schema, 100 devices, a geofence and a threshold rule, so the worker does representative work. Each steady workload ran for 3 minutes.</p>
        <BarChart title="Ingestion latency p99 by workload" unit="ms" rows={[
          { label: '100 devices every 5 s', value: 10 },
          { label: '100 devices every 1 s', value: 4.5 },
          { label: '… plus 20 live dashboards', value: 17 },
          { label: 'Two events, 100 devices each at 1 s', value: 5.3 },
          { label: '… 1 s with the public demo running', value: 5.9 },
          { label: 'Reconnect storm (ack latency)', value: 57 },
        ]} caption="Local development machine. Every reading sent in these workloads was stored, with no server errors." />
        <DataTable caption="Steady and burst workloads (local)" head={['Workload', 'Sent', 'Stored', 'Ingest p50 / p95 / p99 ms', 'Stack cores (median)', 'Stack memory (median)']} rows={[
          ['100 devices every 5 s', '3,601', '3,601', '5.1 / 7.7 / 10', '0.23', '480 MiB'],
          ['100 devices every 1 s', '18,001', '18,001', '1.9 / 3.1 / 4.5', '0.38', '462 MiB'],
          ['… plus 20 live dashboards', '18,001', '18,001', '1.7 / 5.8 / 17', '0.38', '473 MiB'],
          ['Two events, 100 devices each at 1 s', '36,002', '36,002', '2.0 / 3.4 / 5.3', '0.62', '649 MiB'],
          ['Bursts of 2,500 and 10,000 readings', '14,501', '7,299 (74 requests refused with 429)', '4.9 / 42 / 75', '0.21', '471 MiB'],
          ['Reconnect storm (WebSocket)', '11,800', '11,800 (1,601 retried after 429)', 'ack 19 / 49 / 57', '0.15', '552 MiB'],
        ]} />
        <p className="small muted">The 10,000-reading burst deliberately exceeds the per-event cap (3,000 per 10 s). Refused requests stored nothing and are meant to be retried, as the SDKs do; the 2,500 burst was fully accepted.</p>
      </Section>

      <Section id="memory" title="Memory consumption">
        <div className="lp-split">
          <BarChart title="Control plane, idle" unit="MiB" rows={[
            { label: 'API (with MQTT broker)', value: 57 }, { label: 'Orchestrator', value: 50 }, { label: 'Control Postgres', value: 27 },
            { label: 'Traefik', value: 20 }, { label: 'Valkey', value: 10 },
          ]} caption="About 165 MiB in total, measured locally (ADR 0038)." />
          <BarChart title="One event stack" unit="MiB" rows={[
            { label: 'Event database, idle', value: 112 }, { label: 'Worker, idle', value: 30 },
            { label: 'Event database at 100 msg/s', value: 140 }, { label: 'Worker at 100 msg/s', value: 50 },
          ]} caption="Limits: database 256 MiB, worker 256 MiB. Measured locally." />
        </div>
        <p className="site-prose">These measurements decided the architecture: a dedicated database container per event fits, so the cheaper shared-database fallback was never needed (<Adr n="0007" />). They also sized production: one research event plus the public demo peaks at roughly 1.1–1.2 GiB of the server's 1.9 GiB (<Adr n="0038" />, an estimate from local measurements).</p>
      </Section>

      <Section id="provisioning" title="Concurrent events and provisioning" band>
        <BarChart title="Provisioning time under load, median" unit="ms" rows={[
          { label: 'No other load', before: 4880, value: 3657 },
          { label: '100 msg/s on another event', before: 4833, value: 3760 },
          { label: '6 of 8 CPUs saturated', before: 5391, value: 3478 },
          { label: 'All 8 CPUs saturated', before: 6147, value: 6008 },
          { label: 'Two provisioned at once', before: 4920, value: 6393 },
        ]} caption="Before: one run before the S27 fixes. After: median of 3–4 trials in the final run, which came straight after other test suites; a quieter run measured 1,683 ms with no load. Two at once is slower after because both trials compete for the disk." />
        <div className="lp-split">
          <div className="site-prose">
            <h3>Root cause: the disk, not the CPU</h3>
            <p>Two fsync-heavy disk writers pushed provisioning to a median of 36.9 s (database initialization alone 17.7 s), while memory pressure barely mattered (1.7 s). Provisioning is disk-bound. The fixes within our control (polling latency and a serial worker start) took typical provisioning from 4.9 s to 1.5–3.7 s (<Adr n="0033" />).</p>
          </div>
          <DataTable head={['Load during provisioning', 'Median (range)', 'Teardown']} rows={[
            ['2.2 GiB memory pressure', '1,674 ms (1,238–1,929)', '271 ms'],
            ['Two fsync-heavy disk writers', '36,884 ms (24,054–52,550)', '8,873 ms'],
          ]} />
        </div>
      </Section>

      <Section id="scale" title="A full free-tier event">
        <p className="site-prose">The free beta allows 100 devices for 72 hours at one reading every 10 seconds: <strong>2,592,000 readings</strong>, a 1.72 GB database. Building that event exposed failures no feature milestone had found. Each fix was structural; memory and CPU limits stayed the same (<Adr n="0034" />, <Adr n="0035" />).</p>
        <div className="lp-split">
          <BarChart log title="Endpoint response on the full event" unit="ms" rows={[
            { label: 'Setup inspector', before: 300000, value: 46, note: 'was over 5 minutes' },
            { label: 'Open Playback (summary)', before: 5000, value: 1800, note: 'was a 500 after 5 s' },
            { label: 'Live state (every snapshot)', before: 150, value: 5 },
          ]} caption="Worst case of each measured range; local. Logarithmic scale because the improvements span five orders of magnitude." />
          <DataTable caption="Background jobs on the full event (local)" head={['Job', 'Before', 'After']} rows={[
            ['Analytics', 'failed (time limit, then out of memory)', '54 s alone · 60 s with live ingestion'],
            ['PDF report', 'failed (worker restart, call-stack overflow)', '63 s, 16 pages'],
            ['Complete archive', 'failed (out of memory)', '391–401 s alone · 530 s with ingestion, 217 MiB'],
          ]} />
        </div>
        <Stats items={[['9,001 / 9,001', 'Readings stored during all three jobs', '15 min of live free-tier ingestion, 20 dashboards'], ['37 ms', 'Ingestion p99 meanwhile', 'p50 5.4 ms'], ['0', 'Out-of-memory kills', 'database and worker within limits']]} />
        <p className="small muted">Limitation: while a heavy query holds the event database's single CPU, dashboard updates lagged (p95 1.4 s, worst 15.9 s). Ingestion was unaffected.</p>
      </Section>

      <Section id="playback" title="Historical playback and export performance" band>
        <div className="lp-split">
          <DataTable caption="Ingestion while researchers use Playback (full event, local)" head={['Run', 'Stored / sent', 'Ingest p50 / p95 / p99']} rows={[
            ['Shared database pool, before', '66 / 630', 'timeouts at 60 s'],
            ['After the fixes, 5 Playback users', '1,801 / 1,801', '7.5 / 26 / 45 ms'],
            ['… plus 10 stress readers', '1,201 / 1,201', '11 / 48 / 114 ms'],
          ]} />
          <BarChart title="Exporting the whole 2.59 M-reading event" unit="s" rows={[
            { label: 'JSON Lines (821 MiB)', value: 14 }, { label: 'CSV (284 MiB)', value: 17 }, { label: 'GeoJSON (586 MiB)', value: 9 },
            { label: 'Ordered read, all rows', before: 27.3, value: 21.5, note: 'no temp files' },
          ]} caption="The ordered read used 961 MB of temporary sort files before a (measured_at, id) index removed the sort. Local." />
        </div>
      </Section>

      <Section id="browser" title="Browser map with 100 devices">
        <BarChart title="Frames per second with live updates at 10 readings/s" unit="fps" rows={[
          { label: 'Conspectus layers, offline grid', before: 19.7, value: 36.3 },
        ]} caption="Before and after throttling live snapshots to one per second per event. Headless Chromium with software WebGL (SwiftShader): a pessimistic floor, not a user's GPU. The JavaScript heap stayed flat over a 2.5-minute run." />
      </Section>

      <Section id="production" title="Production measurements" band>
        <p className="site-prose">The live acceptance script ran the whole researcher lifecycle against the production server over the public internet on 3 December 2026: <strong>19 of 19 checks passed</strong>, from provisioning through REST, WebSocket and MQTT over TLS, alerts, exports, report and archive, to verified destruction and an offline-verified signed receipt.</p>
        <DataTable caption="Production server: DigitalOcean Droplet, 1 vCPU / 2 GiB, one run" head={['Measurement', 'Result', 'Notes']} rows={[
          ['Provision an isolated event stack', '8.5 s', 'orchestrator time (8.7 s in an earlier run); 14.3 s from the API request, including the scheduled start'],
          ['Destroy it and verify every removal', '0.55 s', '7 verified steps; 1.1 s from the request'],
          ['REST request with 2 readings', '0.8 s', 'round trip from a laptop over the internet, TLS included'],
          ['MQTT over TLS: connect, publish, acknowledgement', '1.2 s', 'from a laptop over the internet, including the TLS connection'],
          ['PDF report', '2.8 s', '6 pages, a small test event (4 readings)'],
          ['Complete archive', '2.8 s', '32 KB, same event'],
          ['Production image build on the server', '2 min 9 s', ''],
        ]} />
        <p className="small muted">Single run with a tiny dataset: these show the system working end to end on the real server, not its capacity. Network timings include the distance from the client to the server. Load benchmarks on the production server are still to come.</p>
      </Section>

      <Section id="method" title="Method and limitations">
        <div className="lp-split">
          <div className="site-prose">
            <h3>Method</h3>
            <ul>
              <li>k6 (1 CPU, 512 MiB) sends all traffic through Traefik, the same path devices use.</li>
              <li>A driver samples every Conspectus container's CPU and memory (without page cache) and each event's queue depth every 2 s, waits for the queue to drain and records database growth.</li>
              <li>Dashboard latency is the time from a reading's timestamp to the first live snapshot that shows it.</li>
              <li>The full free-tier dataset is written directly into the event database with realistic row shapes; pushing it through the API would take hours at the event cap.</li>
            </ul>
          </div>
          <div className="site-prose">
            <h3>Limitations</h3>
            <ul>
              <li>Local machine with more CPU than production; disk behaviour differs too.</li>
              <li>Short runs (3 minutes per steady workload; 15 minutes for the jobs run).</li>
              <li>Browser numbers use software rendering; real GPUs will do better.</li>
              <li>One unreproduced 11-minute stall of an event database's connections was seen once in an early run; safeguards were added and it has not recurred.</li>
            </ul>
          </div>
        </div>
        <p className="small muted">Reproduce: <code>sh scripts/bench.sh</code> (about 45 minutes). Results land in a git-ignored folder; the summarized tables are in <a href={TESTING} rel="noreferrer">TESTING.md</a>. Architecture context: <A to="/engineering">engineering</A>.</p>
      </Section>
    </SitePage>
  );
}
