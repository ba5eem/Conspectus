import type { TelemetrySchema } from './telemetry.ts';

/**
 * OpenAPI 3.1 description of the device-facing API (S22). Generated per event: the server URL is the
 * event host, and (for authenticated researchers) the telemetry message schema includes the event's
 * own fields. Contract-tested in tests/integration/onboarding.test.ts.
 */
const jsonType: Record<string, object> = {
  number: { type: 'number' }, integer: { type: 'integer' }, string: { type: 'string', maxLength: 1024 },
  boolean: { type: 'boolean' }, timestamp: { type: 'string', format: 'date-time' }, json: { description: 'Any JSON value up to 4096 bytes' },
};

export function messageSchema(schema?: TelemetrySchema | null): object {
  const props: Record<string, object> = {
    message_id: { type: 'string', minLength: 1, maxLength: 128, description: 'Unique per device; retries with the same id are reported as duplicates (idempotent).' },
    device_id: { type: 'string', description: 'Optional; must match the authenticated device.' },
    timestamp: { type: 'string', format: 'date-time', description: 'Measurement time (device clock, ISO-8601). Preserved exactly; at most 5 minutes in the future.' },
  };
  const required = ['message_id', 'timestamp'];
  for (const f of schema?.fields ?? []) {
    props[f.name] = {
      ...jsonType[f.type],
      ...(f.label || f.description ? { description: [f.label, f.description, f.unit ? `unit: ${f.unit}` : ''].filter(Boolean).join(' · ') } : {}),
      ...(f.min !== undefined ? { minimum: f.min } : {}), ...(f.max !== undefined ? { maximum: f.max } : {}),
      ...(f.enum ? { enum: f.enum } : {}),
    };
    if (f.required) required.push(f.name);
  }
  return { type: 'object', required, properties: props, additionalProperties: schema ? schema.additionalFields !== 'reject' : true };
}

export function deviceOpenApi(o: { serverUrl: string; slugExample: string; schema?: TelemetrySchema | null }): object {
  const result = {
    type: 'object', required: ['message_id', 'status'],
    properties: { message_id: { type: ['string', 'null'] }, status: { enum: ['accepted', 'duplicate', 'rejected'] }, errors: { type: 'array', items: { type: 'string' } } },
  };
  const summary = {
    type: 'object', required: ['accepted', 'duplicates', 'rejected', 'results'],
    properties: { accepted: { type: 'integer' }, duplicates: { type: 'integer' }, rejected: { type: 'integer' }, results: { type: 'array', items: { $ref: '#/components/schemas/MessageResult' } } },
  };
  const error = { type: 'object', required: ['error'], properties: { error: { type: 'string' }, message: { type: 'string' }, retryAfterSeconds: { type: 'integer' } } };
  const err = (d: string) => ({ description: d, content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } });
  return {
    openapi: '3.1.0',
    info: {
      title: `Conspectus device API (${o.slugExample})`, version: '1',
      description: 'Device-facing endpoints of one Conspectus event. A 200 response means every message marked "accepted" is durably committed. '
        + 'Retry anything not acknowledged with the same message_id. MQTT (topic conspectus/v1/<event>/devices/<device_id>/telemetry, results on .../ack) and the WebSocket frame protocol are described in the event\'s Connect panel.',
    },
    servers: [{ url: o.serverUrl }],
    components: {
      securitySchemes: {
        deviceToken: { type: 'http', scheme: 'bearer', description: 'Per-device token (cxd_...). Shown once at registration.' },
        enrollmentToken: { type: 'http', scheme: 'bearer', description: 'Restricted enrollment token (cxe_...) or single-device provisioning code (cxp_...).' },
      },
      schemas: { Message: messageSchema(o.schema), MessageResult: result, IngestSummary: summary, Error: error },
    },
    paths: {
      '/api/v1/telemetry': {
        post: {
          summary: 'Send one message, an array, or {"messages": [...]} (max 500 per request, 2 MiB).', security: [{ deviceToken: [] }],
          requestBody: { required: true, content: { 'application/json': { schema: { oneOf: [
            { $ref: '#/components/schemas/Message' }, { type: 'array', maxItems: 500, items: { $ref: '#/components/schemas/Message' } },
            { type: 'object', required: ['messages'], properties: { messages: { type: 'array', maxItems: 500, items: { $ref: '#/components/schemas/Message' } } } },
          ] } } } },
          responses: {
            200: { description: 'Per-message results; accepted messages are committed.', content: { 'application/json': { schema: { $ref: '#/components/schemas/IngestSummary' } } } },
            400: err('Empty batch'), 401: err('Missing, invalid or revoked device token'), 403: err('Network not allowed by the event'),
            404: err('Unknown event'), 409: err('Event not accepting data (not live)'), 413: err('Batch too large'),
            429: err('Rate limited: nothing stored; retry after Retry-After seconds. A batch larger than the reported limitPer10s never fits: split it.'), 503: err('Temporarily unavailable; retry later'),
          },
        },
      },
      '/api/v1/ping': {
        get: {
          summary: 'Connectivity test: authenticates the device token and reports the event window. Stores nothing.', security: [{ deviceToken: [] }],
          responses: {
            200: { description: 'Authenticated', content: { 'application/json': { schema: { type: 'object', required: ['ok', 'device_id', 'event_state', 'server_time'], properties: {
              ok: { const: true }, device_id: { type: 'string' }, event: { type: 'string' }, event_state: { type: 'string' }, server_time: { type: 'string', format: 'date-time' },
              accepts_measurements_from: { type: 'string', format: 'date-time' }, accepts_measurements_until: { type: 'string', format: 'date-time' } } } } } },
            401: err('Missing, invalid or revoked device token'), 404: err('Unknown event'), 409: err('Event not live'),
          },
        },
      },
      '/api/v1/enroll': {
        post: {
          summary: 'Self-registration with an enrollment token; returns the device token once.', security: [{ enrollmentToken: [] }],
          requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['deviceId'], properties: {
            deviceId: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$' }, name: { type: 'string', maxLength: 120 }, description: { type: 'string', maxLength: 500 },
            latitude: { type: 'number' }, longitude: { type: 'number' }, expectedIntervalSeconds: { type: 'integer', minimum: 1 } } } } } },
          responses: {
            201: { description: 'Device registered', content: { 'application/json': { schema: { type: 'object', required: ['device_id', 'token', 'ingest_url'], properties: {
              device_id: { type: 'string' }, token: { type: 'string' }, ingest_url: { type: 'string' }, websocket_url: { type: 'string' } } } } } },
            400: err('Invalid device fields'), 401: err('Invalid, revoked or expired enrollment token'),
            409: err('Device exists, token exhausted, or the event device limit is reached'), 429: err('Too many attempts'),
          },
        },
      },
      '/api/v1/ws': {
        get: {
          summary: 'WebSocket ingestion (upgrade). Auth: Authorization header, or a first {"type":"auth","token":...} frame within 5 s. Frames: telemetry (with ref) → ack after commit.',
          security: [{ deviceToken: [] }, {}], responses: { 101: { description: 'Switching protocols' } },
        },
      },
    },
  };
}
