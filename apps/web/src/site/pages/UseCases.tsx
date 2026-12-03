import { A, Section, SitePage, Note } from '../Site';

/**
 * Illustrative scenarios (S32). They describe how the implemented features fit each kind of study; none
 * of them is a real customer, partner or testimonial.
 */
type UseCase = { id: string; title: string; who: string; scenario: string; devices: string; features: string[]; outcome: string };

const CASES: UseCase[] = [
  { id: 'university', title: 'University research', who: 'Research groups, graduate students and teaching labs',
    scenario: 'A graduate student runs a three-day field campaign for a thesis. Instead of building a one-off dashboard and database, the lab books an event, rehearses with the simulator during preflight, and invites the supervisor as an observer.',
    devices: 'GPS trackers, sensor nodes or prototype hardware over HTTPS or MQTT',
    features: ['Collaborator roles: owner, administrator, observer', 'Preflight test data that can be cleared', 'Event templates to repeat the setup next term', 'PDF report with methods and limitations for the thesis appendix'],
    outcome: 'A complete, documented export for the thesis and a signed receipt for the data management plan.' },
  { id: 'drones', title: 'Drone research', who: 'UAV and swarm researchers',
    scenario: 'A team flies a formation of six drones over a survey area. Altitude limits and a no-fly polygon are alerts; the operators watch battery margins live, and afterwards replay the flight to compare planned and flown paths.',
    devices: 'Flight controllers or companion computers over MQTT or WebSocket',
    features: ['3D altitude columns on the live map', 'Geofence exit and dwell alerts, threshold alerts on battery', 'Device groups for each formation wing', 'Playback with trails and per-device comparison'],
    outcome: 'Flight tracks as GeoJSON, raw telemetry in JSON Lines and an after-action replay.' },
  { id: 'robotics', title: 'Autonomous robotics', who: 'Ground-robot and AGV field trials',
    scenario: 'Three ground robots cover a test site autonomously. A proximity rule alerts when two robots come too close, an offline rule flags a robot that stops reporting, and analytics compute coverage, distance and availability per robot.',
    devices: 'Robot onboard computers using the Python or JavaScript SDK',
    features: ['Proximity and offline alerts with severity and acknowledgement', 'SDK buffering through wireless dead zones', 'Analytics: distance, derived speed, availability, gaps', 'Parquet export for analysis in Python or R'],
    outcome: 'Comparable trial metrics without writing a logging backend for each robot.' },
  { id: 'environment', title: 'Environmental monitoring', who: 'Air, water and soil quality studies',
    scenario: 'A field team deploys stationary sensors along a river for a 72-hour sampling campaign. Each field has units, ranges and warning levels; a threshold alert fires when turbidity crosses the study\'s limit.',
    devices: 'Sensor nodes and weather stations over HTTPS, or LoRaWAN through The Things Stack or ChirpStack',
    features: ['No-code schema with units, ranges and warning levels', 'LoRaWAN webhooks with built-in Cayenne LPP decoding', 'Field statistics, trends and histograms', 'CSV for spreadsheets, Parquet for data science'],
    outcome: 'A clean time series per sensor, with outliers and gaps identified and the method stated.' },
  { id: 'gps', title: 'GPS tracking', who: 'Mobility, logistics and animal-movement studies',
    scenario: 'A study tracks vehicles across a campus over several days. Zones are drawn on the map; the analysis reports time spent in each zone, distance travelled and the reporting quality of each tracker.',
    devices: 'Off-the-shelf trackers, phones or Raspberry Pi units',
    features: ['Clustering, trails and device panels on the live map', 'Zone time and geofence analytics', 'KML and GeoJSON overlays for existing study areas', 'Optional read-only public page showing only chosen fields'],
    outcome: 'Movement data the researchers own, deleted from the platform on schedule.' },
  { id: 'wsn', title: 'Wireless sensor networks', who: 'Networking and embedded-systems research',
    scenario: 'Researchers evaluate a mesh of low-power nodes. Radio metadata from LoRaWAN uplinks and per-node reporting intervals show delivery quality; the inspector shows every message as it arrived, including rejected ones.',
    devices: 'Microcontroller nodes over MQTT, or LoRaWAN gateways',
    features: ['Message inspector with rejected payloads and reasons', 'Interval, gap and delay analytics; loss estimated only for regular reporters', 'Duplicate and out-of-order handling', 'Original payloads preserved in the archive'],
    outcome: 'Delivery and latency measurements that can be reproduced from the archived raw data.' },
  { id: 'sar', title: 'Search-and-rescue exercises', who: 'Training exercises and drills',
    scenario: 'An exercise coordinator assigns search sectors as geofences. Team trackers appear live; offline detection flags a team that went silent, and the after-action review replays the exercise with annotations.',
    devices: 'Personal trackers and radios with GPS',
    features: ['Sector geofences with entry and exit alerts', 'Offline detection and alert acknowledgement', 'Annotations on the timeline', 'Playback for the debrief'],
    outcome: 'A shared picture during the drill and a replay for the lessons-learned session.' },
  { id: 'field', title: 'Scientific field experiments', who: 'Any short campaign with instruments in the field',
    scenario: 'An engineering team tests prototypes outdoors for a week. They define the telemetry the prototypes already produce, connect over the protocol their firmware speaks, and leave with a checksummed archive of everything.',
    devices: 'Whatever the prototypes speak: HTTPS, WebSocket, MQTT or LoRaWAN',
    features: ['Versioned schemas editable during the event', 'Built-in simulator to rehearse with faults and dropouts', 'Complete archive with SHA-256 manifest', 'Signed deletion receipt'],
    outcome: 'Results ready for publication, and no forgotten server holding the data afterwards.' },
];

export function UseCasesPage({ signedIn }: { signedIn?: boolean }) {
  return (
    <SitePage path="/use-cases" signedIn={signedIn} eyebrow="Use cases" title="One operating picture, many kinds of field work."
      lede={<p>Conspectus fits any study that needs a shared live view of devices for a few days, followed by clean data and nothing left behind. The scenarios below are illustrations of how its features fit each field.</p>}>
      <Note title="Illustrative scenarios">These examples are hypothetical. They do not describe real customers, partners or endorsements.</Note>
      <nav className="site-chips" aria-label="Use cases">{CASES.map((c) => <a key={c.id} href={`#${c.id}`}>{c.title}</a>)}</nav>
      {CASES.map((c, i) => (
        <Section key={c.id} id={c.id} title={c.title} kicker={c.who} band={i % 2 === 1}>
          <div className="site-case">
            <div className="site-prose">
              <p><strong>Scenario.</strong> {c.scenario}</p>
              <p><strong>Devices.</strong> {c.devices}</p>
              <p><strong>Outcome.</strong> {c.outcome}</p>
            </div>
            <div>
              <p className="site-kicker">Features used</p>
              <ul className="site-checks">{c.features.map((f) => <li key={f}>{f}</li>)}</ul>
            </div>
          </div>
        </Section>
      ))}
      <section className="lp-cta">
        <h2>Try it with simulated devices</h2>
        <p>The live demo runs drones, environmental sensors, robots and a search-and-rescue exercise, no sign-up needed.</p>
        <div className="hero-actions"><A to="/demo" className="button">Launch live demo</A><A to="/docs" className="button ghost">Read the docs</A><A to="/login" className="button ghost">Create an event</A></div>
      </section>
    </SitePage>
  );
}
