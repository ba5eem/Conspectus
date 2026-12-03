import { A, Cards, Code, DataTable, Note, REPO, Section, SitePage, Toc } from '../Site';
import { Figure, IngestionFlow } from '../Diagrams';

/**
 * Developer documentation hub (S32). It organises and explains; the detailed references stay in the
 * repository (devices.md, lorawan.md, SDK and example READMEs) and the per-event Connect panel, which fills
 * in the event's real address.
 */
const GH = `${REPO}/blob/main`;
const TREE = `${REPO}/tree/main`;

export function DocsPage({ signedIn }: { signedIn?: boolean }) {
  return (
    <SitePage path="/docs" signedIn={signedIn} eyebrow="Developer documentation" title="Connect your devices."
      lede={<p>Everything you need to get telemetry from your hardware into a Conspectus event, written for researchers as much as for developers. You don't need to be a software engineer: if your device can make a web request or publish an MQTT message, it can talk to Conspectus.</p>}>
      <Note title="Your event fills in the details">Inside an event, <strong>Devices → Connect devices</strong> shows these same instructions with your event's real address, ready-to-copy snippets, enrollment tokens, QR codes, a downloadable OpenAPI document and a <strong>Diagnose</strong> button per device. The examples below use <code>my-event</code> as a placeholder.</Note>
      <Toc items={[['start', 'Quick start'], ['concepts', 'Key ideas'], ['protocols', 'Protocols'], ['auth', 'Authentication'], ['schema', 'Telemetry schema'], ['examples', 'API examples'], ['sdks', 'SDKs'], ['hardware', 'Device integration'], ['offline', 'Offline buffering'], ['limits', 'Limits'], ['troubleshooting', 'Troubleshooting'], ['reference', 'Reference']]} />

      <Section id="start" title="Quick start in five steps">
        <ol className="lp-steps site-steps">
          {[
            ['1', 'Create an event', 'Sign in, choose dates and the number of devices. Your environment is built at the start of preflight.'],
            ['2', 'Describe your data', 'In Setup, add the fields your devices send (for example temperature, battery) and mark which ones are latitude and longitude.'],
            ['3', 'Register devices', 'Add devices one by one or from a CSV. Each gets its own token, shown once: copy it into your device.'],
            ['4', 'Send a test reading', 'Use the ping endpoint to check the token, then send a reading. During preflight, test data can be cleared before the event starts.'],
            ['5', 'Watch it live', 'Open the Map tab. Devices appear as soon as their first position is stored.'],
          ].map(([n, t, d]) => <li key={n}><span className="lp-step-n">STEP {n}</span><strong>{t}</strong><p>{d}</p></li>)}
        </ol>
        <p className="small muted">No hardware yet? Every event has a built-in simulator that sends realistic drones, vehicles or sensors through the real pipeline, and there is a <A to="/demo">live demo</A>.</p>
      </Section>

      <Section id="concepts" title="Key ideas" band>
        <Cards items={[
          ['Event', 'One research activity with a start and end. It has its own address, like my-event.conspectus.cyclebyte.dev, and its own isolated environment.'],
          ['Device', 'Anything that sends readings: a tracker, drone, robot, sensor node or gateway. Each has a device ID you choose and its own token.'],
          ['Reading (message)', 'One measurement at one moment: a timestamp, a unique message ID, and the values your schema defines.'],
          ['Acknowledgement', 'Conspectus’s reply that a reading is safely stored. Until a device receives it, the device should keep the reading.'],
          ['Schema', 'The list of fields you expect, with types, units and ranges. Readings that break it are rejected with a clear reason.'],
          ['Preflight', 'Up to 7 days before the start to connect and test devices. Test data is marked and can be cleared.'],
        ]} />
      </Section>

      <Section id="protocols" title="Supported protocols">
        <Figure caption="All four protocols feed the same pipeline: authenticate, validate, store, and only then acknowledge.">
          <IngestionFlow />
        </Figure>
        <DataTable head={['Protocol', 'Best for', 'Address', 'Acknowledgement']} rows={[
          ['HTTPS REST', 'Most devices, scripts, gateways; simplest to start', <code>POST https://my-event.…/api/v1/telemetry</code>, 'HTTP 200 with a result per reading'],
          ['WebSocket', 'Always-connected devices sending often', <code>wss://my-event.…/api/v1/ws</code>, 'An ack frame per batch, in order'],
          ['MQTT over TLS', 'Microcontrollers and existing MQTT firmware', <code>mqtts://my-event.…:8883</code>, 'PUBACK (QoS 1) once stored, results on an ack topic'],
          ['LoRaWAN', 'Low-power long-range sensors', 'A webhook from The Things Stack or ChirpStack', 'HTTP 200 to the network server'],
        ]} />
        <p className="small muted">Not sure? Start with HTTPS. Detailed guides: <a href={`${GH}/docs/integrations/devices.md`} rel="noreferrer">connecting devices</a> · <a href={`${GH}/docs/integrations/lorawan.md`} rel="noreferrer">LoRaWAN</a>.</p>
      </Section>

      <Section id="auth" title="Authentication" band>
        <div className="lp-split">
          <div className="site-prose">
            <p>Every device authenticates with <strong>its own token</strong> (it starts with <code>cxd_</code>). Treat it like a password: anyone holding it can send data as that device.</p>
            <ul>
              <li><strong>HTTPS:</strong> header <code>Authorization: Bearer cxd_…</code></li>
              <li><strong>WebSocket:</strong> the same header, or a first frame <code>{'{"type":"auth","token":"cxd_…"}'}</code></li>
              <li><strong>MQTT:</strong> username = event slug, password = device token</li>
              <li><strong>LoRaWAN:</strong> an integration token (<code>cxi_…</code>) configured in your network server's webhook</li>
            </ul>
            <p>Never put a token in a URL. You can revoke or rotate a token from the Devices tab at any time.</p>
          </div>
          <div className="site-prose">
            <h3>Many devices? Let them register themselves</h3>
            <p>Create an <strong>enrollment token</strong> (limited number of devices and an expiry date). Each device calls <code>POST /api/v1/enroll</code> with its ID and receives its own token once. For a single device, a <strong>QR code</strong> holds a single-use code valid for 30 minutes plus the endpoints.</p>
            <Code title="Test a token (stores nothing)">{`curl -H "Authorization: Bearer $DEVICE_TOKEN" \\
  https://my-event.conspectus.cyclebyte.dev/api/v1/ping`}</Code>
          </div>
        </div>
      </Section>

      <Section id="schema" title="Telemetry schema and message format">
        <div className="lp-split">
          <div className="site-prose">
            <p>You design the schema in the browser, without code: each field has a name, type (number, text, true/false), optional unit, minimum and maximum, allowed values and warning levels. Map fields to meanings such as latitude, longitude, altitude or battery so the map and analytics know what they are.</p>
            <p>Every reading needs three things besides your fields:</p>
            <DataTable head={['Field', 'Meaning']} rows={[
              [<code>message_id</code>, 'Unique per device, created when the reading is measured. Reuse it when retrying.'],
              [<code>timestamp</code>, 'When it was measured (ISO 8601, UTC), not when it was sent.'],
              [<code>device_id</code>, 'Optional on HTTPS and WebSocket (the token identifies the device); in the topic for MQTT.'],
            ]} />
            <p className="small muted">Schemas are versioned and can change while the event runs; each reading keeps the version it was checked against.</p>
          </div>
          <Code title="A reading">{`{
  "message_id": "drone-001-000042",
  "device_id":  "drone-001",
  "timestamp":  "2026-12-07T10:30:00Z",
  "latitude":   10.3105,
  "longitude":  123.9784,
  "altitude":   45.2,
  "battery":    78,
  "temperature": 32,
  "flight_mode": "AUTO"
}`}</Code>
        </div>
      </Section>

      <Section id="examples" title="API examples" band>
        <div className="lp-split">
          <Code title="HTTPS: send one or many readings">{`curl -X POST https://my-event.conspectus.cyclebyte.dev/api/v1/telemetry \\
  -H "Authorization: Bearer $DEVICE_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '[
    {"message_id":"buoy-07-1002","timestamp":"2026-12-07T10:30:00Z","temperature":21.5},
    {"message_id":"buoy-07-1003","timestamp":"2026-12-07T10:30:10Z","temperature":21.6}
  ]'`}</Code>
          <Code title="The reply: one result per reading">{`{ "accepted": 2, "duplicates": 1, "rejected": 1, "results": [
  { "message_id": "buoy-07-1001", "status": "duplicate" },
  { "message_id": "buoy-07-1002", "status": "accepted" },
  { "message_id": "buoy-07-1003", "status": "accepted" },
  { "message_id": "buoy-07-1004", "status": "rejected",
    "errors": ["temperature: 99 above maximum 60"] }
] }`}</Code>
          <Code title="MQTT with the mosquitto clients">{`mosquitto_pub -h my-event.conspectus.cyclebyte.dev -p 8883 \\
  --cafile /etc/ssl/certs/ca-certificates.crt \\
  -u my-event -P "$DEVICE_TOKEN" -i buoy-07 -q 1 \\
  -t conspectus/v1/my-event/devices/buoy-07/telemetry \\
  -m '{"message_id":"buoy-07-1005","timestamp":"2026-12-07T10:30:20Z","temperature":21.4}'

# results arrive on .../devices/buoy-07/ack`}</Code>
          <Code title="WebSocket frames">{`→ {"type":"auth","token":"cxd_…"}
← {"type":"ready","event":"my-event","device_id":"rover-2",…}
→ {"type":"telemetry","ref":"b1","messages":[
     {"message_id":"rover-2-77","timestamp":"2026-12-07T10:30:00Z","speed":1.2}]}
← {"type":"ack","ref":"b1","accepted":1,"duplicates":0,"rejected":0,
   "results":[{"message_id":"rover-2-77","status":"accepted"}],…}`}</Code>
        </div>
        <p className="small muted">A batch can hold up to 500 readings. The <strong>status</strong> of each reading is <code>accepted</code> (stored), <code>duplicate</code> (already stored earlier: also fine) or <code>rejected</code> (fix the payload; see <code>errors</code>). Each event's OpenAPI document is downloadable from its Connect panel.</p>
      </Section>

      <Section id="sdks" title="SDKs">
        <p className="site-prose">The SDKs do the reliability work for you: they stamp each reading with a timestamp and message ID, keep it in a buffer that survives restarts, send in batches, retry with backoff, and only remove a reading once it is acknowledged. They live in the repository and are installed from their folders (they are not yet published to package registries).</p>
        <div className="lp-split">
          <Code title="Python (REST or MQTT, SQLite buffer)">{`from conspectus import Client, ping

BASE = "https://my-event.conspectus.cyclebyte.dev"
ping(BASE, TOKEN)                       # check the token

client = Client(BASE, token=TOKEN, device_id="buoy-07",
                buffer_path="/var/lib/buoy/conspectus.db")
client.record({"temperature": 21.4, "lat": 10.31, "lon": 123.97})
client.start(interval_s=10)             # send in the background`}</Code>
          <Code title="JavaScript (REST, WebSocket or MQTT)">{`import { ConspectusClient, ping } from '@conspectus/sdk';

const BASE = 'https://my-event.conspectus.cyclebyte.dev';
await ping(BASE, TOKEN);

const client = new ConspectusClient({ baseUrl: BASE, token: TOKEN,
  deviceId: 'rover-2', bufferFile: 'conspectus-buffer.json' });
client.record({ temperature: 21.4, lat: 10.31, lon: 123.97 });
await client.flush();                   // or client.start(10000)`}</Code>
        </div>
        <p className="small"><a href={`${TREE}/sdk/python`} rel="noreferrer">Python SDK</a> · <a href={`${TREE}/sdk/javascript`} rel="noreferrer">JavaScript SDK</a> · both include Docker instructions, so nothing needs installing on your computer to try them.</p>
      </Section>

      <Section id="hardware" title="Device integration" band>
        <Cards items={[
          ['ESP32', <>Wi-Fi microcontroller example sending over HTTPS. <a href={`${TREE}/examples/esp32`} rel="noreferrer">examples/esp32</a></>],
          ['Arduino', <>MQTT over TLS sketch. <a href={`${TREE}/examples/arduino`} rel="noreferrer">examples/arduino</a></>],
          ['Raspberry Pi', <>Python script with a systemd service, so it starts on boot and buffers through outages. <a href={`${TREE}/examples/raspberry-pi`} rel="noreferrer">examples/raspberry-pi</a></>],
          ['cURL and shell', <>A script with retries using the same message ID. <a href={`${TREE}/examples/curl`} rel="noreferrer">examples/curl</a></>],
          ['LoRaWAN', <>Webhooks from The Things Stack v3 and ChirpStack v4, devices registered by DevEUI, built-in Cayenne LPP decoding. <a href={`${GH}/docs/integrations/lorawan.md`} rel="noreferrer">LoRaWAN guide</a></>],
          ['Sample payloads', <>Single readings, batches and example replies. <a href={`${TREE}/examples/payloads`} rel="noreferrer">examples/payloads</a></>],
        ]} />
        <p className="small muted">The firmware examples are not yet validated on physical hardware; the SDKs and the LoRaWAN adapters are tested against a running Conspectus stack and documented formats.</p>
      </Section>

      <Section id="offline" title="Offline buffering: don't lose readings in the field">
        <div className="lp-split">
          <ol className="site-prose site-rules">
            <li><strong>Give each reading a unique message ID when it is measured</strong>, together with the measurement time.</li>
            <li><strong>Keep every reading until it is acknowledged</strong> as <code>accepted</code> or <code>duplicate</code>.</li>
            <li><strong>Resend with the same message ID</strong> after a network error, timeout, 429, 409 or 5xx. Conspectus stores it once and reports <code>duplicate</code> for repeats.</li>
            <li><strong>Back off</strong>: wait longer after each failure, and honour <code>Retry-After</code>.</li>
            <li><strong>Don't resend rejected readings unchanged</strong>: fix the payload or the schema first.</li>
          </ol>
          <div className="site-prose">
            <p>A device that was out of coverage for an hour can upload its backlog in batches when it reconnects. What counts for the free-beta reporting limit is the spacing of the readings' <em>timestamps</em>, not how fast they arrive.</p>
            <p>Late readings are placed at their measurement time on the map and in playback, and delayed data never raises a current alarm. Conspectus can't recover readings a device never recorded, so make sure the device stores them.</p>
          </div>
        </div>
      </Section>

      <Section id="limits" title="Limits (free beta)" band>
        <DataTable head={['Limit', 'Value']} rows={[
          ['Devices per event', 'up to 100 active'],
          ['Reporting rate', 'one reading per device every 10 s, by measurement time (closer than 9 s is rejected with code reporting_interval)'],
          ['Upload rate', '300 readings per device and 3,000 per event per 10 s'],
          ['Batch size', 'up to 500 readings per request or frame'],
          ['Accepted timestamps', 'from the start of preflight to the end of the event, at most 5 minutes in the future'],
          ['Storage', 'about 4 GiB per event'],
        ]} />
      </Section>

      <Section id="troubleshooting" title="Troubleshooting">
        <DataTable head={['What you see', 'What it means', 'What to do']} rows={[
          ['401 or MQTT “not authorized”', 'Token missing, wrong, revoked or rotated', 'Copy the current token from the Devices tab; check the Authorization header format'],
          ['404', 'Wrong event address, or the event no longer exists', 'Use the address shown in the Connect panel'],
          ['409 “not live”', 'The event hasn’t reached preflight yet, or has ended', 'Check the event schedule; keep readings buffered'],
          ['429 rate_limited', 'Too many readings in 10 seconds', 'Wait for retryAfterSeconds; send smaller batches; nothing in that request was stored'],
          ['rejected, code reporting_interval', 'Readings closer than 10 s apart on the free beta', 'Report every 10 s or more; don’t retry these readings'],
          ['rejected with errors', 'The reading doesn’t match your schema (type, range, allowed values)', 'Fix the payload, or adjust the schema in Setup'],
          ['503 with Retry-After', 'Ingestion paused to protect the platform', 'Keep buffering and retry later'],
          ['507', 'The event reached its storage quota', 'Export what you need; reduce reporting frequency or payload size'],
          ['Device not on the map', 'No position mapped, or readings rejected', 'Map latitude and longitude in Setup; use Diagnose on the device'],
        ]} />
        <p className="small muted">The <strong>Diagnose</strong> button on each device shows its last accepted reading, last refusal and recent validation errors with hints. Still stuck? See <A to="/contact">contact</A>.</p>
      </Section>

      <Section id="reference" title="Reference documentation" band>
        <Cards items={[
          ['Connecting devices', <a href={`${GH}/docs/integrations/devices.md`} rel="noreferrer">docs/integrations/devices.md</a>],
          ['LoRaWAN', <a href={`${GH}/docs/integrations/lorawan.md`} rel="noreferrer">docs/integrations/lorawan.md</a>],
          ['Deletion receipts', <a href={`${GH}/docs/deletion-receipts.md`} rel="noreferrer">Verify a signed receipt</a>],
          ['Map providers', <a href={`${GH}/docs/map-providers.md`} rel="noreferrer">docs/map-providers.md</a>],
          ['Simulator', <a href={`${TREE}/services/simulator`} rel="noreferrer">services/simulator</a>],
          ['Architecture', <A to="/engineering">Engineering overview</A>],
        ]} />
      </Section>
    </SitePage>
  );
}
