import { Aedes, type Client } from 'aedes';
import { diagnoseToken, noteConnection } from './routes/onboarding.ts';
import { createServer, type Server, type Socket } from 'node:net';
import { normalizeIp } from './ipallow.ts';
import { createServer as createTlsServer } from 'node:tls';
import { existsSync, readFileSync } from 'node:fs';
import type { FastifyBaseLogger } from 'fastify';
import { HttpError, type Ctx } from './context.ts';
import {
  MAX_BATCH, authenticateDevice, deviceStillValid, ingestMessages, resolveLiveEvent, storeRejected, unpackMessages,
  type DeviceIdentity, type IngestSummary,
} from './ingest-core.ts';

/**
 * MQTT ingestion (ADR 0008). Embedded broker in the API process, so it shares the event DB
 * pools and network attachments with REST ingestion.
 *
 *   CONNECT   username = event slug, password = device token
 *   PUBLISH   conspectus/v1/<slug>/devices/<device_id>/telemetry   (only your own topic, no retain)
 *   SUBSCRIBE conspectus/v1/<slug>/devices/<device_id>/ack         (only your own ack topic)
 *
 * QoS 1/2: the PUBACK/PUBREC is sent only after the messages are committed to the event DB
 * (authorizePublish completes after the commit). Per-message results are published to the ack topic.
 * QoS 0: stored the same way, but the device gets no transport acknowledgement (best effort).
 */
export const MAX_MQTT_PAYLOAD = 1024 * 1024;
const SWEEP_MS = 3000;

export const mqttTopics = (slug: string, deviceKey: string) => ({
  telemetry: `conspectus/v1/${slug}/devices/${deviceKey}/telemetry`,
  ack: `conspectus/v1/${slug}/devices/${deviceKey}/ack`,
});

interface Session { eventId: string; slug: string; ip: string; device: DeviceIdentity; telemetry: string; ack: string }

/** Client IP: from the PROXY protocol header (trusted proxy listener) or the socket itself. */
const clientIp = (c: Client): string => normalizeIp((c.conn as any)?.cxClientIp ?? (c.conn as any)?.remoteAddress);

/**
 * Reads a PROXY protocol v1 header ("PROXY TCP4 src dst sport dport\\r\\n") sent by the reverse
 * proxy, records the original client address on the socket, then hands the socket to the broker.
 * Only the trusted proxy may use this listener; anything else is closed (ADR 0018).
 */
export function proxyProtocolHandler(trusts: (addr: string) => boolean, handle: (s: Socket) => void, log: FastifyBaseLogger) {
  return (socket: Socket) => {
    if (!trusts(socket.remoteAddress ?? '')) { socket.destroy(); return; }
    let buf = Buffer.alloc(0);
    const timer = setTimeout(() => socket.destroy(), 5000);
    const onData = (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      const end = buf.indexOf('\r\n');
      if (end < 0) { if (buf.length > 108) socket.destroy(); return; }
      socket.off('data', onData);
      clearTimeout(timer);
      const m = /^PROXY (TCP4|TCP6) ([0-9a-fA-F.:]+) [0-9a-fA-F.:]+ \d+ \d+$/.exec(buf.subarray(0, end).toString('latin1'));
      if (!m) { log.warn('mqtt proxy listener: bad PROXY header'); socket.destroy(); return; }
      (socket as any).cxClientIp = m[2];
      const rest = buf.subarray(end + 2);
      if (rest.length) socket.unshift(rest);
      handle(socket);
    };
    socket.on('data', onData);
    socket.on('error', () => {});
  };
}

function authError(code: 3 | 4 | 5, message: string) {
  return Object.assign(new Error(message), { returnCode: code as any });
}

export interface MqttHandle { close(): Promise<void>; clientCount(): number }

export async function startMqtt(ctx: Ctx, log: FastifyBaseLogger, trustsProxy: (addr: string) => boolean = () => false): Promise<MqttHandle> {
  const sessions = new WeakMap<Client, Session>();
  const connected = new Set<Client>();

  const broker = await Aedes.createBroker({
    connectTimeout: 10_000,
    maxClientsIdLength: 128,
    maxTopicLevels: 8,
    queueLimit: 42,

    authenticate(client, username, password, done) {
      (async () => {
        const slug = username ?? '';
        const token = password?.toString('utf8') ?? '';
        const ip = clientIp(client);
        let ev: any;
        try {
          ev = await resolveLiveEvent(ctx, slug, ip);
        } catch (e) {
          if (e instanceof HttpError) return done(authError(e.status === 409 || e.status === 403 ? 5 : 4, e.status === 403 ? 'not authorized from this network' : 'bad credentials'), null);
          throw e;
        }
        const device = await authenticateDevice(ctx.eventDbs.get(ev, 'ingest'), token);
        if (!device) {
          const why = await diagnoseToken(ctx.eventDbs.get(ev, 'ingest'), token);
          void noteConnection(ctx, ev.id, why.deviceKey, 'mqtt', why.reason);
          return done(authError(4, 'bad credentials'), null);
        }
        void noteConnection(ctx, ev.id, device.device_key, 'mqtt');
        const t = mqttTopics(slug, device.device_key);
        sessions.set(client, { eventId: ev.id, slug, ip, device, telemetry: t.telemetry, ack: t.ack });
        done(null, true);
      })().catch((err) => {
        log.warn({ code: err?.code }, 'mqtt authenticate failed');
        done(authError(3, 'server unavailable'), null);
      });
    },

    authorizeSubscribe(client, sub, cb) {
      const s = sessions.get(client);
      // Only the device's own ack topic; anything else gets a failure SUBACK (0x80).
      if (s && sub.topic === s.ack) return cb(null, { ...sub, qos: Math.min(sub.qos, 1) as 0 | 1 });
      cb(null, null);
    },

    authorizePublish(client, packet, cb) {
      if (!client) return cb(null); // broker-internal publishes (acks)
      const s = sessions.get(client);
      if (!s || packet.topic !== s.telemetry) return cb(new Error('not authorized for this topic'));
      if (packet.retain) return cb(new Error('retained messages are not allowed'));
      const payload = Buffer.isBuffer(packet.payload) ? packet.payload : Buffer.from(packet.payload);
      if (payload.length > MAX_MQTT_PAYLOAD) return cb(new Error('payload too large'));

      (async (): Promise<IngestSummary> => {
        const ev = await resolveLiveEvent(ctx, s.slug, s.ip);
        if (ev.id !== s.eventId) throw new HttpError(409, 'event_changed');
        const db = ctx.eventDbs.get(ev, 'ingest');
        if (!(await deviceStillValid(db, s.device))) throw new HttpError(401, 'device_revoked');
        let body: unknown;
        let parsed = true;
        try { body = JSON.parse(payload.toString('utf8')); } catch { parsed = false; }
        const messages = parsed ? unpackMessages(body) : [];
        const envelopeError = !parsed ? 'payload is not valid JSON'
          : messages.length === 0 ? 'empty batch: send an object, an array, or {"messages": [...]}'
          : messages.length > MAX_BATCH ? `at most ${MAX_BATCH} messages per publish` : null;
        if (envelopeError) {
          await storeRejected(db, s.device.id, [{ errors: [envelopeError], payload: parsed ? body : { raw: payload.toString('utf8').slice(0, 1024) } }]);
          return { accepted: 0, duplicates: 0, rejected: 1, results: [{ message_id: null, status: 'rejected', errors: [envelopeError] }] };
        }
        return ingestMessages(ev, db, s.device, messages, 'mqtt');
      })().then(
        (summary) => {
          cb(null); // PUBACK/PUBREC goes out now: data is already committed
          broker.publish({
            cmd: 'publish', topic: s.ack, qos: 1, dup: false, retain: false,
            payload: Buffer.from(JSON.stringify({ ...summary, received_at: new Date().toISOString() })),
          }, () => {});
        },
        (err) => {
          // No acknowledgement: the client disconnects and (QoS >= 1) redelivers after reconnecting.
          if (!(err instanceof HttpError)) log.warn({ code: err?.code }, 'mqtt ingest failed');
          if (err instanceof HttpError && err.status === 429) {
            broker.publish({ cmd: 'publish', topic: s.ack, qos: 0, dup: false, retain: false,
              payload: Buffer.from(JSON.stringify({ error: 'rate_limited', message: err.message, retry_after_s: err.extra.retryAfterSeconds })) }, () => {});
          }
          cb(err instanceof Error ? err : new Error(String(err)));
        },
      );
    },
  });

  broker.on('client', (c) => connected.add(c));
  broker.on('clientDisconnect', (c) => connected.delete(c));
  broker.on('clientError', (c, err) => log.debug({ client: c?.id, err: err.message }, 'mqtt client error'));

  // Disconnect devices whose credentials were revoked/rotated or whose event is no longer live.
  const sweep = setInterval(async () => {
    for (const c of connected) {
      const s = sessions.get(c);
      if (!s) continue;
      try {
        const ev = await resolveLiveEvent(ctx, s.slug, s.ip);
        if (ev.id !== s.eventId || !(await deviceStillValid(ctx.eventDbs.get(ev, 'ingest'), s.device))) c.close();
      } catch (e) {
        if (e instanceof HttpError) c.close();
      }
    }
  }, SWEEP_MS);

  const servers: Server[] = [];
  const port = Number(process.env.MQTT_PORT ?? 1883);
  servers.push(createServer(broker.handle).listen(port, '0.0.0.0'));
  // Behind the TLS-terminating proxy: PROXY protocol carries the device's address (ADR 0018).
  const proxyPort = Number(process.env.MQTT_PROXY_PORT ?? 0);
  if (proxyPort) servers.push(createServer(proxyProtocolHandler(trustsProxy, (s) => broker.handle(s as any), log)).listen(proxyPort, '0.0.0.0'));
  const certFile = process.env.MQTT_TLS_CERT_FILE;
  const keyFile = process.env.MQTT_TLS_KEY_FILE;
  if (certFile && keyFile && existsSync(certFile) && existsSync(keyFile)) {
    const tlsPort = Number(process.env.MQTT_TLS_PORT ?? 8883);
    servers.push(createTlsServer({ cert: readFileSync(certFile), key: readFileSync(keyFile), minVersion: 'TLSv1.2' }, broker.handle).listen(tlsPort, '0.0.0.0'));
    log.info(`MQTT listening on :${port} and TLS :${tlsPort}`);
  } else {
    log.info(`MQTT listening on :${port} (TLS disabled: no certificate configured)`);
  }

  return {
    clientCount: () => connected.size,
    async close() {
      clearInterval(sweep);
      for (const s of servers) s.close();
      await new Promise<void>((r) => broker.close(() => r()));
    },
  };
}
