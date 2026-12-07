# Conspectus SDK for JavaScript

Buffered, retrying, idempotent telemetry upload for Conspectus events, for Node 18+ and browsers. No required dependencies; the MQTT transport needs `mqtt` (v5). WebSocket uses the global `WebSocket` (browsers, Node 22+).

```js
import { ConspectusClient, ping, enroll } from '@conspectus/sdk';

const BASE = 'https://coastal-survey.conspectus.example';     // your event's address (Connect panel)
await ping(BASE, TOKEN);                                       // tests the token, stores nothing

const client = new ConspectusClient({ baseUrl: BASE, token: TOKEN, deviceId: 'rover-2', bufferFile: 'conspectus-buffer.json' });
await client.recordDurable({ temperature: 21.4, lat: 10.31, lon: 123.97 }); // saved in the buffer, or throws
const r = await client.flush();                                // or client.start(5000)
console.log(r.accepted, r.remaining, await client.deadLetters());
```

Transports: `transport: 'http'` (default), `'ws'` with `transportOptions: { url: 'wss://<event-host>/api/v1/ws' }`, or `'mqtt'` with `transportOptions: { url: 'mqtts://<event-host>:8883', eventSlug, ca }`. Browsers: pass `buffer: new LocalStorageBuffer()`.

Self-registration: `const { token } = await enroll(BASE, 'cxe_...', 'rover-2')` (shown once: store it).

## Run with Docker

No Node on your machine? Install this folder into a throwaway container (from `sdk/javascript`):

```bash
docker run --rm -v "$PWD:/sdk:ro" -w /app node:24-alpine sh -c 'npm init -y >/dev/null && npm install /sdk >/dev/null && \
  node --input-type=module -e "import { ping } from \"@conspectus/sdk\"; console.log(await ping(process.argv[1], process.argv[2]))" \
  https://<event>.conspectus.cyclebyte.dev cxd_<token>'
```

## Guarantees and limits

**Recording.** `await client.recordDurable(values)` resolves with the `message_id` only after the reading is saved in the buffer, and rejects with `ConspectusBufferError` if it isn't (full disk, denied access, browser quota, unreadable or corrupt buffer file); the reading is then not buffered and you can retry. `client.record(values)` is the earlier fire-and-forget form and still returns the `message_id` at once: a failed save is rolled back and reported through the `onBufferError(err, messageId)` option, `client.lastBufferError` and `stats.bufferErrors`. A buffer file that exists but can't be read or parsed is an error, never silently treated as empty.

**Stopping.** `stop()` ends the background loop: no new flush starts after it is called (a flush already in flight finishes but doesn't reschedule; `stop()` doesn't wait for it). `close()` stops the loop, waits for in-flight work, then closes the transport. Calling `start()` again runs exactly one loop.

Same model as the Python SDK: timestamps set when recorded, `message_id` reused on retries (no duplicates stored), persistent buffer (file or localStorage, bounded by `maxBuffered`), removal only after an `accepted`/`duplicate` acknowledgement, rejected messages in `deadLetters()`, exponential backoff with jitter honouring `Retry-After` and the server's batch allowance, `ConspectusAuthError` for 401/403/404. Data a device never recorded can't be recovered.

## Validation

`tests/integration/sdk-js.test.ts` runs it against a Conspectus stack in Docker over HTTP, WebSocket and MQTT (offline buffer, backoff, duplicates, dead letters, enrollment). Installing this folder alone into `node:24-alpine` and calling `ping` against the public deployment was checked on 2026-12-03. Not tested on physical devices or in every browser.

License: Apache-2.0.
