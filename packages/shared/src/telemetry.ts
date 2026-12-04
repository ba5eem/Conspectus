import { z } from 'zod';

export const FIELD_TYPES = ['number', 'integer', 'string', 'boolean', 'timestamp', 'json'] as const;
export const SEMANTIC_KEYS = ['latitude', 'longitude', 'altitude', 'battery', 'speed', 'heading', 'signal'] as const;
export type SemanticKey = (typeof SEMANTIC_KEYS)[number];
export const ENVELOPE_KEYS: ReadonlySet<string> = new Set(['message_id', 'device_id', 'timestamp']);
export const MAX_JSON_FIELD_BYTES = 4096;
export const MAX_FUTURE_SKEW_MS = 5 * 60 * 1000;

const fieldName = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]{0,62}$/, 'field names: letters, digits, underscore; max 63 chars')
  .refine((n) => !ENVELOPE_KEYS.has(n), 'reserved envelope key');

export const fieldDefSchema = z.object({
  name: fieldName,
  label: z.string().max(80).optional(),
  type: z.enum(FIELD_TYPES),
  unit: z.string().max(20).optional(),
  required: z.boolean().default(false),
  min: z.number().optional(),
  max: z.number().optional(),
  enum: z.array(z.string().max(64)).max(50).optional(),
  description: z.string().max(500).optional(),
  warningMin: z.number().optional(),
  warningMax: z.number().optional(),
  visualization: z.enum(['line', 'gauge', 'text', 'none']).optional(),
});

const mappingSchema = z.object(Object.fromEntries(SEMANTIC_KEYS.map((k) => [k, fieldName.optional()])) as Record<SemanticKey, z.ZodOptional<typeof fieldName>>);

export const telemetrySchemaDef = z
  .object({
    fields: z.array(fieldDefSchema).max(100),
    mapping: mappingSchema.default({}),
    additionalFields: z.enum(['keep', 'reject']).default('keep'),
  })
  .superRefine((s, ctx) => {
    const byName = new Map(s.fields.map((f) => [f.name, f]));
    if (byName.size !== s.fields.length) ctx.addIssue({ code: 'custom', message: 'field names must be unique', path: ['fields'] });
    for (const [key, target] of Object.entries(s.mapping)) {
      if (!target) continue;
      const f = byName.get(target);
      if (!f) ctx.addIssue({ code: 'custom', message: `mapping.${key} refers to unknown field "${target}"`, path: ['mapping', key] });
      else if (f.type !== 'number' && f.type !== 'integer') ctx.addIssue({ code: 'custom', message: `mapping.${key} must refer to a numeric field`, path: ['mapping', key] });
    }
    if (!!s.mapping.latitude !== !!s.mapping.longitude) ctx.addIssue({ code: 'custom', message: 'map both latitude and longitude, or neither', path: ['mapping'] });
    for (const f of s.fields) {
      if (f.min !== undefined && f.max !== undefined && f.min > f.max) ctx.addIssue({ code: 'custom', message: `${f.name}: min > max`, path: ['fields'] });
      if (f.enum && f.type !== 'string') ctx.addIssue({ code: 'custom', message: `${f.name}: enum requires type string`, path: ['fields'] });
    }
  });

export type TelemetrySchema = z.output<typeof telemetrySchemaDef>;
export type FieldDef = z.output<typeof fieldDefSchema>;

export interface MessageValidation {
  ok: boolean;
  errors: string[];
  messageId?: string;
  deviceKey?: string;
  measuredAt?: Date;
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function checkField(f: FieldDef, v: unknown): string | null {
  switch (f.type) {
    case 'number':
      if (typeof v !== 'number' || !Number.isFinite(v)) return `${f.name}: expected number`;
      break;
    case 'integer':
      if (typeof v !== 'number' || !Number.isInteger(v)) return `${f.name}: expected integer`;
      break;
    case 'string':
      if (typeof v !== 'string') return `${f.name}: expected string`;
      if (v.length > 1024) return `${f.name}: string longer than 1024`;
      if (f.enum && !f.enum.includes(v)) return `${f.name}: must be one of ${f.enum.join(', ')}`;
      return null;
    case 'boolean':
      return typeof v === 'boolean' ? null : `${f.name}: expected boolean`;
    case 'timestamp':
      return typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? null : `${f.name}: expected ISO-8601 timestamp`;
    case 'json':
      return JSON.stringify(v).length > MAX_JSON_FIELD_BYTES ? `${f.name}: JSON value larger than ${MAX_JSON_FIELD_BYTES} bytes` : null;
  }
  const n = v as number;
  if (f.min !== undefined && n < f.min) return `${f.name}: ${n} below minimum ${f.min}`;
  if (f.max !== undefined && n > f.max) return `${f.name}: ${n} above maximum ${f.max}`;
  return null;
}

/** Validates one telemetry message against an event schema (no code execution: data-driven rules only). */
/**
 * `positionOnly`: the message carries only a position (a guest's phone, ADR 0041), so the event's other
 * required sensor fields are not demanded; types, ranges and unknown-field rules still apply.
 */
export function validateMessage(schema: TelemetrySchema | null, msg: unknown, now: Date = new Date(), opts: { positionOnly?: boolean } = {}): MessageValidation {
  const errors: string[] = [];
  if (!isPlainObject(msg)) return { ok: false, errors: ['message must be a JSON object'] };
  const messageId = msg.message_id;
  if (typeof messageId !== 'string' || messageId.length < 1 || messageId.length > 128) errors.push('message_id: required string (1-128 chars)');
  const deviceKey = msg.device_id;
  if (deviceKey !== undefined && typeof deviceKey !== 'string') errors.push('device_id: must be a string');
  let measuredAt: Date | undefined;
  if (typeof msg.timestamp !== 'string' || Number.isNaN(Date.parse(msg.timestamp))) errors.push('timestamp: required ISO-8601 string');
  else {
    measuredAt = new Date(msg.timestamp);
    if (measuredAt.getTime() > now.getTime() + MAX_FUTURE_SKEW_MS) errors.push('timestamp: more than 5 minutes in the future');
  }
  if (schema) {
    const known = new Set(schema.fields.map((f) => f.name));
    for (const f of schema.fields) {
      const v = msg[f.name];
      if (v === undefined || v === null) {
        if (f.required && !opts.positionOnly) errors.push(`${f.name}: required`);
        continue;
      }
      const e = checkField(f, v);
      if (e) errors.push(e);
    }
    if (schema.additionalFields === 'reject') {
      for (const k of Object.keys(msg)) if (!known.has(k) && !ENVELOPE_KEYS.has(k)) errors.push(`${k}: unknown field (schema rejects additional fields)`);
    }
    const sem = extractSemantics(schema, msg);
    if (sem.latitude !== undefined && (sem.latitude < -90 || sem.latitude > 90)) errors.push('latitude out of range [-90, 90]');
    if (sem.longitude !== undefined && (sem.longitude < -180 || sem.longitude > 180)) errors.push('longitude out of range [-180, 180]');
  }
  return {
    ok: errors.length === 0,
    errors,
    messageId: typeof messageId === 'string' ? messageId : undefined,
    deviceKey: typeof deviceKey === 'string' ? deviceKey : undefined,
    measuredAt,
  };
}

/** Pulls semantic properties (lat/lon, battery, ...) out of a payload using the schema mapping. */
export function extractSemantics(schema: TelemetrySchema | null, payload: Record<string, unknown>): Partial<Record<SemanticKey, number>> {
  const out: Partial<Record<SemanticKey, number>> = {};
  if (!schema) return out;
  for (const key of SEMANTIC_KEYS) {
    const field = schema.mapping[key];
    if (!field) continue;
    const v = payload[field];
    if (typeof v === 'number' && Number.isFinite(v)) out[key] = v;
  }
  return out;
}
