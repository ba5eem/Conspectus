# Conspectus SDK for JavaScript

Buffered, retrying, idempotent telemetry upload for Conspectus events, for Node 18+ and browsers. No required dependencies; the MQTT transport needs `mqtt` (v5). WebSocket uses the global `WebSocket` (browsers, Node 22+).

```js
import { ConspectusClient, ping, enroll } from '@conspectus/sdk';

const BASE = 'https://coastal-survey.conspectus.example';     // your event's address (Connect panel)
await ping(BASE, TOKEN);                                       // tests the token, stores nothing

const client = new ConspectusClient({ baseUrl: BASE, token: TOKEN, deviceId: 'rover-2', bufferFile: 'conspectus-buffer.json' });
client.record({ temperature: 21.4, lat: 10.31, lon: 123.97 }); // timestamp + message_id set now
const r = await client.flush();                                // or client.start(5000)
console.log(r.accepted, r.remaining, await client.deadLetters());
```

Transports: `transport: 'http'` (default), `'ws'` with `transportOptions: { url: 'wss://<event-host>/api/v1/ws' }`, or `'mqtt'` with `transportOptions: { url: 'mqtts://<event-host>:8883', eventSlug, ca }`. Browsers: pass `buffer: new LocalStorageBuffer()`.

Self-registration: `const { token } = await enroll(BASE, 'cxe_...', 'rover-2')` (shown once: store it).

## Guarantees and limits

Same model as the Python SDK: timestamps set at `record()`, `message_id` reused on retries (no duplicates stored), persistent buffer (file or localStorage, bounded by `maxBuffered`), removal only after an `accepted`/`duplicate` acknowledgement, rejected messages in `deadLetters()`, exponential backoff with jitter honouring `Retry-After` and the server's batch allowance, `ConspectusAuthError` for 401/403/404. Data a device never recorded can't be recovered.

## Validation

`tests/integration/sdk-js.test.ts` runs it against a Conspectus stack in Docker over HTTP, WebSocket and MQTT (offline buffer, backoff, duplicates, dead letters, enrollment). Not tested on physical devices or in every browser.

License: Apache-2.0.
