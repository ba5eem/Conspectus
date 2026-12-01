import { z } from 'zod';
import { DEMO_SCENARIOS } from './demo.ts';
import { telemetrySchemaDef } from './telemetry.ts';

/**
 * Event templates (ADR 0023): a reusable event setup ("blueprint") applied to a new event's own
 * database once it is provisioned. No devices or credentials: those are per event.
 */
const ring = z.array(z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)])).min(4).max(500);
export const blueprintSchema = z.object({
  schema: telemetrySchemaDef.nullable(),
  groups: z.array(z.object({ name: z.string().trim().min(1).max(60), color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(), description: z.string().max(300).optional() })).max(50).default([]),
  geofences: z.array(z.object({ name: z.string().trim().min(1).max(80), ring })).max(50).default([]),
  rules: z.array(z.object({
    name: z.string().trim().min(1).max(80), field: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,62}$/), op: z.enum(['>', '>=', '<', '<=']), threshold: z.number(),
    group: z.string().max(60).optional(),
  })).max(100).default([]),
  mapCenter: z.object({ lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180), zoom: z.number().min(0).max(20) }).optional(),
  timezone: z.string().max(64).optional(),
  preflightDays: z.number().int().min(0).max(7).optional(),
  expectedDevices: z.number().int().min(1).max(10_000).optional(),
});
export type Blueprint = z.output<typeof blueprintSchema>;

export interface TemplateSummary { id: string; name: string; description: string; builtIn: boolean; createdAt?: string | null }

/** Built-in starter templates, derived from the demo scenarios (without devices). */
export const BUILTIN_TEMPLATES: (TemplateSummary & { blueprint: Blueprint })[] = DEMO_SCENARIOS.map((s) => ({
  id: `builtin-${s.id}`,
  name: s.title,
  description: `Starter setup: ${s.schema.fields.filter((f) => !['latitude', 'longitude'].includes(f.name)).map((f) => f.name).join(', ')} fields, ${s.geofences.length} geofence(s), ${s.rules.length} alert rule(s).`,
  builtIn: true,
  blueprint: blueprintSchema.parse({
    schema: { fields: s.schema.fields, mapping: s.schema.mapping, additionalFields: 'keep' },
    groups: [], geofences: s.geofences, rules: s.rules, mapCenter: s.center, timezone: 'UTC',
  }),
}));
