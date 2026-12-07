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
  // `holes`: interior rings (exclusion zones inside the fence), kept so a template recreates the same area (#74).
  geofences: z.array(z.object({ name: z.string().trim().min(1).max(80), ring, holes: z.array(ring).max(20).optional() })).max(50).default([]),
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

/** Starter templates not derived from a demo scenario (S23, SPEC §18: GPS tracking, weather stations). */
const square = (lat: number, lon: number, m: number): [number, number][] => {
  const dLat = m / 111_320, dLon = m / (111_320 * Math.cos((lat * Math.PI) / 180));
  return [[lon - dLon, lat - dLat], [lon + dLon, lat - dLat], [lon + dLon, lat + dLat], [lon - dLon, lat + dLat], [lon - dLon, lat - dLat]];
};
BUILTIN_TEMPLATES.push(
  {
    id: 'builtin-gps-tracking', name: 'GPS tracking', builtIn: true,
    description: 'Starter setup: position, altitude, speed, heading, battery and signal; a home-base geofence and a low-battery rule.',
    blueprint: blueprintSchema.parse({
      schema: { fields: [
        { name: 'lat', type: 'number', label: 'Latitude', unit: '°', required: true }, { name: 'lon', type: 'number', label: 'Longitude', unit: '°', required: true },
        { name: 'alt', type: 'number', label: 'Altitude', unit: 'm' }, { name: 'speed', type: 'number', label: 'Speed', unit: 'm/s', min: 0 },
        { name: 'heading', type: 'number', label: 'Heading', unit: '°', min: 0, max: 360 }, { name: 'battery', type: 'number', label: 'Battery', unit: '%', min: 0, max: 100, warningMin: 20, visualization: 'gauge' },
        { name: 'rssi', type: 'integer', label: 'Signal', unit: 'dBm', min: -140, max: 0 }, { name: 'hdop', type: 'number', label: 'HDOP', min: 0, warningMax: 5 },
      ], mapping: { latitude: 'lat', longitude: 'lon', altitude: 'alt', speed: 'speed', heading: 'heading', battery: 'battery', signal: 'rssi' }, additionalFields: 'keep' },
      geofences: [{ name: 'Home base', ring: square(51.5007, -0.1246, 150) }],
      rules: [{ name: 'Low battery', field: 'battery', op: '<', threshold: 15 }],
      mapCenter: { lat: 51.5007, lon: -0.1246, zoom: 14 }, timezone: 'UTC',
    }),
  },
  {
    id: 'builtin-weather-station', name: 'Weather stations', builtIn: true,
    description: 'Starter setup: stationary stations (manual locations) with temperature, humidity, pressure, wind, rain and solar; heat and gust rules.',
    blueprint: blueprintSchema.parse({
      schema: { fields: [
        { name: 'temperature', type: 'number', label: 'Air temperature', unit: '°C', min: -60, max: 60, warningMax: 38 },
        { name: 'humidity', type: 'number', label: 'Relative humidity', unit: '%', min: 0, max: 100, visualization: 'gauge' },
        { name: 'pressure', type: 'number', label: 'Pressure', unit: 'hPa', min: 850, max: 1090 },
        { name: 'wind_speed', type: 'number', label: 'Wind speed', unit: 'm/s', min: 0, max: 80, warningMax: 17 },
        { name: 'wind_dir', type: 'number', label: 'Wind direction', unit: '°', min: 0, max: 360 },
        { name: 'rain_mm', type: 'number', label: 'Rain (interval)', unit: 'mm', min: 0 },
        { name: 'solar', type: 'number', label: 'Solar irradiance', unit: 'W/m²', min: 0, max: 1500 },
        { name: 'battery', type: 'number', label: 'Battery', unit: 'V', min: 0, max: 15, warningMin: 11.5 },
      ], mapping: { battery: 'battery' }, additionalFields: 'keep' },
      rules: [{ name: 'Heat', field: 'temperature', op: '>', threshold: 38 }, { name: 'Gale gusts', field: 'wind_speed', op: '>', threshold: 17 }],
      mapCenter: { lat: 47.3769, lon: 8.5417, zoom: 9 }, timezone: 'UTC',
    }),
  },
);

/** Schema presets for the schema editor and creation wizard (from the built-in templates). */
export const SCHEMA_PRESETS = BUILTIN_TEMPLATES.filter((t) => t.blueprint.schema).map((t) => ({ id: t.id, name: t.name, schema: t.blueprint.schema! }));
