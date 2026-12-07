/**
 * Conspectus device SDK for JavaScript (Node 18+ and browsers). No required dependencies; MQTT needs
 * the `mqtt` package. Same reliability model as the Python SDK:
 *
 * - recordDurable() stamps the measurement time and a unique message_id when the value is taken and
 *   resolves only after the reading is saved in the persistent buffer (a JSON file in Node, localStorage
 *   in browsers, or memory); it rejects with ConspectusBufferError if the save fails, and the reading is
 *   then not buffered. record() is the fire-and-forget form (returns the message_id at once); a failed
 *   save is rolled back and reported through onBufferError, lastBufferError and stats.bufferErrors.
 * - flush() sends batches; a message leaves the buffer only when acknowledged as accepted or duplicate
 *   (both mean "durably stored"). Rejected messages go to deadLetters() with their validation errors.
 * - Network errors, 429 and 5xx keep the data and back off exponentially with jitter, honouring
 *   Retry-After and shrinking batches to the server's allowance. Retries reuse the message_id.
 * - 401/403/404 throw ConspectusAuthError; the data stays buffered.
 *
 * The platform cannot recover measurements a device never recorded.
 *
 * @module @conspectus/sdk
 */

export class ConspectusError extends Error {
  /** @param {string} message @param {number|null} [status] @param {unknown} [body] */
  constructor(message, status = null, body = null) { super(message); this.name = 'ConspectusError'; this.status = status; this.body = body; }
}
export class ConspectusAuthError extends ConspectusError {
  constructor(message, status, body) { super(message, status, body); this.name = 'ConspectusAuthError'; }
}
/** The persistent buffer could not be read or written (full disk, denied access, quota, corrupt file). */
export class ConspectusBufferError extends ConspectusError {
  constructor(message, cause) { super(message); this.name = 'ConspectusBufferError'; this.cause = cause; }
}
class Transient extends Error {
  constructor(message, retryAfter = null, limit = null) { super(message); this.retryAfter = retryAfter; this.limit = limit; }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const uid = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`).replace(/-/g, '');

/** URL of a device endpoint: event host (https://<slug>.<domain>) or path form (https://<domain>/api/v1/ingest/<slug>). */
export function endpoint(baseUrl, name) {
  const base = baseUrl.replace(/\/+$/, '');
  return base.includes('/api/v1/ingest/') ? `${base}/${name}` : `${base}/api/v1/${name}`;
}

async function request(method, url, token, body, timeoutMs = 15000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method, signal: ctl.signal,
      headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
    return { status: res.status, body: parsed, headers: res.headers };
  } finally { clearTimeout(t); }
}

/** Connectivity test: authenticates the device token, stores nothing. */
export async function ping(baseUrl, token) {
  const r = await request('GET', endpoint(baseUrl, 'ping'), token);
  if (r.status === 200) return r.body;
  throw new ([401, 403, 404].includes(r.status) ? ConspectusAuthError : ConspectusError)(`ping failed: HTTP ${r.status}`, r.status, r.body);
}

/** Self-registration with an enrollment token or QR provisioning code; returns { device_id, token, ... } once. */
export async function enroll(baseUrl, enrollmentToken, deviceId, extra = {}) {
  const r = await request('POST', endpoint(baseUrl, 'enroll'), enrollmentToken, { deviceId, ...extra });
  if (r.status === 201) return r.body;
  throw new ([401, 403, 404].includes(r.status) ? ConspectusAuthError : ConspectusError)(`enrollment failed: HTTP ${r.status}`, r.status, r.body);
}

// ---- Buffers ----
export class MemoryBuffer {
  constructor() { this.state = { outbox: [], dead: [] }; }
  async load() { return this.state; }
  async save(state) { this.state = state; }
}
/**
 * Node: JSON file, written atomically (temp file + rename) on every change. A missing file is an empty
 * buffer; any other read error, or a file that is not valid buffer JSON, throws ConspectusBufferError
 * instead of silently starting empty (which would later overwrite the readings in it).
 */
export class FileBuffer {
  constructor(path) { this.path = path; }
  async load() {
    const fs = await import('node:fs/promises');
    let text;
    try { text = await fs.readFile(this.path, 'utf8'); }
    catch (e) {
      if (e?.code === 'ENOENT') return { outbox: [], dead: [] };
      throw new ConspectusBufferError(`cannot read buffer file ${this.path}: ${e?.message ?? e}`, e);
    }
    return parseBuffer(text, `buffer file ${this.path}`);
  }
  async save(state) {
    const fs = await import('node:fs/promises');
    const tmp = `${this.path}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(state));
    await fs.rename(tmp, this.path);
  }
}
function parseBuffer(text, what) {
  let state;
  try { state = JSON.parse(text); } catch (e) { throw new ConspectusBufferError(`${what} is corrupt (not JSON)`, e); }
  if (!state || typeof state !== 'object' || (state.outbox !== undefined && !Array.isArray(state.outbox))) throw new ConspectusBufferError(`${what} is corrupt (unexpected shape)`);
  return state;
}
/** Browsers: localStorage (keep batches small; localStorage holds a few MB). A quota error on save rejects. */
export class LocalStorageBuffer {
  constructor(key = 'conspectus-buffer') { this.key = key; }
  async load() {
    let text;
    try { text = localStorage.getItem(this.key); } catch (e) { throw new ConspectusBufferError(`cannot read localStorage: ${e?.message ?? e}`, e); }
    return text == null ? { outbox: [], dead: [] } : parseBuffer(text, `localStorage key ${this.key}`);
  }
  async save(state) { localStorage.setItem(this.key, JSON.stringify(state)); }
}

// ---- Transports ----
export class HttpTransport {
  constructor(client) { this.c = client; }
  async send(batch) {
    let r;
    try { r = await request('POST', endpoint(this.c.baseUrl, 'telemetry'), this.c.token, { messages: batch }, this.c.timeoutMs); }
    catch (e) { throw new Transient(`network: ${e.message}`); }
    if (r.status === 200) return r.body.results;
    const ra = r.headers.get('retry-after');
    if (r.status === 429 || r.status >= 500) throw new Transient(`HTTP ${r.status}`, ra ? Number(ra) : null, r.status === 429 ? r.body?.limitPer10s ?? null : null);
    if (r.status === 409) throw new Transient(`event not accepting data: ${r.body?.message ?? ''}`, 30);
    if ([401, 403, 404].includes(r.status)) throw new ConspectusAuthError(`HTTP ${r.status}: ${r.body?.error ?? ''}`, r.status, r.body);
    throw new ConspectusError(`HTTP ${r.status}`, r.status, r.body);
  }
  async close() {}
}

/**
 * WebSocket transport (global WebSocket: browsers, Node 22+). Authenticates with a first `auth` frame
 * (no token in the URL), reconnects with backoff, and resolves each batch on its `ack` frame, which
 * the server sends only after the batch is committed.
 */
export class WebSocketTransport {
  constructor(client, { url, WebSocketImpl = globalThis.WebSocket } = {}) {
    this.c = client; this.url = url; this.WS = WebSocketImpl; this.ws = null; this.ready = null; this.pending = new Map(); this.ref = 0;
  }
  connect() {
    if (this.ready) return this.ready;
    this.ready = new Promise((resolve, reject) => {
      const ws = new this.WS(this.url);
      this.ws = ws;
      const fail = (why) => { this.ready = null; for (const p of this.pending.values()) p.reject(new Transient(why)); this.pending.clear(); reject(new Transient(why)); };
      ws.onopen = () => ws.send(JSON.stringify({ type: 'auth', token: this.c.token }));
      ws.onmessage = (m) => {
        const f = JSON.parse(typeof m.data === 'string' ? m.data : m.data.toString());
        if (f.type === 'ready') resolve(ws);
        else if (f.type === 'ack' || f.type === 'error') {
          const p = this.pending.get(f.ref); if (!p) return;
          this.pending.delete(f.ref);
          if (f.type === 'ack') p.resolve(f.results);
          else p.reject(new Transient(`ws: ${f.code}`, f.retry_after_s ?? null, null));
        }
      };
      ws.onclose = (e) => {
        if (e.code === 4401 || e.code === 4404 || e.code === 4403) { this.ready = null; const err = new ConspectusAuthError(`ws closed ${e.code}: ${e.reason}`, e.code); for (const p of this.pending.values()) p.reject(err); this.pending.clear(); reject(err); }
        else fail(`ws closed ${e.code}`);
      };
      ws.onerror = () => {}; // onclose follows
    });
    return this.ready;
  }
  async send(batch) {
    const ws = await this.connect();
    const ref = ++this.ref;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.pending.delete(ref); reject(new Transient('ws: no ack (not committed); will resend')); }, this.c.timeoutMs);
      this.pending.set(ref, { resolve: (v) => { clearTimeout(t); resolve(v); }, reject: (e) => { clearTimeout(t); reject(e); } });
      ws.send(JSON.stringify({ type: 'telemetry', ref, messages: batch }));
    });
  }
  async close() { try { this.ws?.close(1000); } catch { /* closing */ } this.ready = null; }
}

/**
 * MQTT transport (needs `npm install mqtt`). QoS 1: the broker sends PUBACK only after commit;
 * per-message results arrive on the ack topic. The mqtt client reconnects automatically.
 */
export class MqttTransport {
  constructor(client, { url, eventSlug, deviceId, ca } = {}) {
    this.c = client; this.url = url; this.slug = eventSlug; this.deviceId = deviceId; this.ca = ca; this.mqtt = null; this.acks = []; this.waiters = [];
    this.topic = `conspectus/v1/${eventSlug}/devices/${deviceId}/telemetry`;
    this.ackTopic = `conspectus/v1/${eventSlug}/devices/${deviceId}/ack`;
  }
  async connect() {
    if (this.mqtt) return this.mqtt;
    const { connectAsync } = await import('mqtt');
    this.mqtt = await connectAsync(this.url, { username: this.slug, password: this.c.token, clientId: this.deviceId, clean: true, reconnectPeriod: 2000, ...(this.ca ? { ca: this.ca } : {}) });
    this.mqtt.on('message', (_t, payload) => { const ack = JSON.parse(payload.toString()); const w = this.waiters.shift(); if (w) w(ack); else this.acks.push(ack); });
    await this.mqtt.subscribeAsync(this.ackTopic, { qos: 1 });
    return this.mqtt;
  }
  nextAck() {
    if (this.acks.length) return Promise.resolve(this.acks.shift());
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.waiters = this.waiters.filter((w) => w !== done); reject(new Transient('mqtt: no results on the ack topic')); }, this.c.timeoutMs);
      const done = (a) => { clearTimeout(t); resolve(a); };
      this.waiters.push(done);
    });
  }
  async send(batch) {
    const m = await this.connect();
    const ack = this.nextAck();
    try { await m.publishAsync(this.topic, JSON.stringify({ messages: batch }), { qos: 1 }); }
    catch (e) { ack.catch(() => {}); throw new Transient(`mqtt publish: ${e.message}`); }
    const a = await ack;
    if (a.error) throw new Transient(`mqtt: ${a.error}`, a.retry_after_s ?? null);
    return a.results;
  }
  async close() { await this.mqtt?.endAsync(); this.mqtt = null; }
}

// ---- Client ----
export class ConspectusClient {
  /**
   * @param {object} o
   * @param {string} o.baseUrl event host (https://<slug>.<domain>) or path form (https://<domain>/api/v1/ingest/<slug>)
   * @param {string} o.token device token
   * @param {string} [o.deviceId]
   * @param {string} [o.bufferFile] Node: persistent JSON buffer file
   * @param {object} [o.buffer] custom buffer ({ load(), save(state) })
   * @param {'http'|'ws'|'mqtt'} [o.transport]
   * @param {object} [o.transportOptions] ws: { url }, mqtt: { url, eventSlug, deviceId, ca }
   * @param {(err: ConspectusBufferError, messageId: string) => void} [o.onBufferError] called when a record() save fails
   */
  constructor({ baseUrl, token, deviceId, bufferFile, buffer, transport = 'http', transportOptions = {}, maxBatch = 100, maxBuffered = 100_000,
    timeoutMs = 15000, backoffInitialMs = 1000, backoffMaxMs = 60_000, sleepFn = sleep, onBufferError }) {
    this.baseUrl = baseUrl.replace(/\/+$/, ''); this.token = token; this.deviceId = deviceId;
    this.maxBatch = Math.max(1, Math.min(maxBatch, 500)); this.batch = this.maxBatch; this.maxBuffered = maxBuffered;
    this.timeoutMs = timeoutMs; this.backoffInitialMs = backoffInitialMs; this.backoffMaxMs = backoffMaxMs; this.sleep = sleepFn;
    this.buffer = buffer ?? (bufferFile ? new FileBuffer(bufferFile) : new MemoryBuffer());
    this.transport = transport === 'ws' ? new WebSocketTransport(this, transportOptions)
      : transport === 'mqtt' ? new MqttTransport(this, { deviceId, ...transportOptions }) : new HttpTransport(this);
    this.state = null; this.timer = null; this.lock = Promise.resolve(); this.loop = 0; this.inflight = null;
    this.onBufferError = onBufferError; this.lastBufferError = null;
    this.stats = { recorded: 0, accepted: 0, duplicates: 0, rejected: 0, dropped: 0, retries: 0, bufferErrors: 0 };
  }
  async #state() { this.state ??= await this.buffer.load(); this.state.outbox ??= []; this.state.dead ??= []; return this.state; }
  #exclusive(fn) { const run = this.lock.then(fn, fn); this.lock = run.catch(() => {}); return run; }

  #message(values, { timestamp, messageId } = {}) {
    const ts = timestamp instanceof Date ? timestamp.toISOString() : timestamp ?? new Date().toISOString();
    const message_id = messageId ?? `${this.deviceId ?? 'dev'}-${uid()}`;
    return { message_id, timestamp: ts, ...(this.deviceId ? { device_id: this.deviceId } : {}), ...values };
  }
  /** Appends and saves; on a failed load or save the in-memory buffer is left exactly as before. */
  #append(msg) {
    return this.#exclusive(async () => {
      let s;
      try { s = await this.#state(); } catch (e) { throw e instanceof ConspectusBufferError ? e : new ConspectusBufferError(`buffer load failed: ${e?.message ?? e}`, e); }
      if (s.outbox.some((m) => m.message_id === msg.message_id)) return msg.message_id;
      const before = s.outbox;
      const next = [...before, msg];
      const over = next.length - this.maxBuffered;
      if (over > 0) next.splice(0, over);
      s.outbox = next;
      try { await this.buffer.save(s); }
      catch (e) { s.outbox = before; throw new ConspectusBufferError(`buffer save failed; reading ${msg.message_id} not buffered: ${e?.message ?? e}`, e); }
      if (over > 0) this.stats.dropped += over;
      this.stats.recorded++;
      return msg.message_id;
    });
  }

  /**
   * Buffers one measurement; timestamp = measurement time (now by default). Resolves with the message_id
   * once the reading is saved in the buffer; rejects with ConspectusBufferError (reading not buffered)
   * if the buffer cannot be read or written.
   */
  recordDurable(values, o = {}) { return this.#append(this.#message(values, o)); }

  /**
   * Fire-and-forget form of recordDurable(): returns the message_id at once. The save happens in the
   * background; a failure is rolled back (the reading is not buffered) and reported via onBufferError,
   * lastBufferError and stats.bufferErrors. Use recordDurable() when the caller must know.
   */
  record(values, o = {}) {
    const msg = this.#message(values, o);
    this.#append(msg).catch((e) => {
      this.stats.bufferErrors++; this.lastBufferError = e;
      try { this.onBufferError?.(e, msg.message_id); } catch { /* callback errors are the caller's */ }
    });
    return msg.message_id;
  }
  async buffered() { return this.#exclusive(async () => (await this.#state()).outbox.length); }
  async deadLetters() { return this.#exclusive(async () => [...(await this.#state()).dead]); }

  /** Sends everything buffered with retries; see the module notes. */
  async flush({ maxAttempts = 8 } = {}) {
    return this.#exclusive(async () => {
      const s = await this.#state();
      const res = { accepted: 0, duplicates: 0, rejected: 0, remaining: 0, requests: 0, errors: [] };
      let failures = 0;
      while (s.outbox.length) {
        const batch = s.outbox.slice(0, this.batch);
        res.requests++;
        let results;
        try { results = await this.transport.send(batch); }
        catch (e) {
          if (!(e instanceof Transient)) throw e;
          failures++; this.stats.retries++; res.errors.push(e.message);
          if (e.limit) this.batch = Math.max(1, Math.min(this.batch, Math.floor(e.limit / 2)));
          if (failures >= maxAttempts) break;
          const base = Math.min(this.backoffMaxMs, this.backoffInitialMs * 2 ** (failures - 1));
          await this.sleep(e.retryAfter != null ? e.retryAfter * 1000 : base * (0.5 + Math.random() / 2));
          continue;
        }
        failures = 0;
        const byId = new Map(batch.map((m) => [m.message_id, m]));
        const done = new Set();
        for (const r of results) {
          if (!r.message_id || !byId.has(r.message_id)) continue;
          if (r.status === 'accepted' || r.status === 'duplicate') { done.add(r.message_id); r.status === 'accepted' ? (res.accepted++, this.stats.accepted++) : (res.duplicates++, this.stats.duplicates++); }
          else if (r.status === 'rejected') { done.add(r.message_id); s.dead.push({ message: byId.get(r.message_id), errors: r.errors ?? [], at: new Date().toISOString() }); res.rejected++; this.stats.rejected++; }
        }
        s.outbox = s.outbox.filter((m) => !done.has(m.message_id));
        await this.buffer.save(s);
        if (done.size === 0) break; // nothing acknowledged (unexpected): avoid a hot loop
      }
      res.remaining = s.outbox.length;
      return res;
    });
  }

  /**
   * Flushes every intervalMs in the background (keeps buffering while offline). One loop per client:
   * each start() gets a new generation, and a tick of an older generation never schedules another.
   */
  start(intervalMs = 5000) {
    if (this.timer || this.running) return;
    const gen = ++this.loop;
    this.running = true;
    const tick = async () => {
      this.timer = null;
      if (gen !== this.loop) return;
      const run = this.flush({ maxAttempts: 3 }).catch(() => { /* auth problems: keep buffering */ });
      this.inflight = run;
      await run;
      if (this.inflight === run) this.inflight = null;
      if (gen === this.loop) this.timer = setTimeout(tick, intervalMs);
    };
    this.timer = setTimeout(tick, 0);
  }
  /**
   * Stops the background loop: no flush starts after this is called. A flush already in flight is not
   * cancelled; stop() does not wait for it (close() does). With flush: true, sends what is buffered once more.
   */
  async stop({ flush = true } = {}) {
    this.loop++; this.running = false;
    clearTimeout(this.timer); this.timer = null;
    if (flush) await this.flush({ maxAttempts: 2 }).catch(() => {});
  }
  /** Stops the loop, waits for any in-flight flush and buffer write to settle, then closes the transport. */
  async close() {
    await this.stop({ flush: false });
    await this.inflight;
    await this.lock;
    await this.transport.close();
  }
}
