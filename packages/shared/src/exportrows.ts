import { csvRow } from './csv.ts';
import { ENVELOPE_KEYS } from './telemetry.ts';

/**
 * Row formats shared by the individual exports (API) and the event archive (worker), so a file
 * means the same thing wherever it was downloaded (ADR 0015).
 */
export interface RawRow {
  device_key: string; message_id: string; measured_at: Date | string; received_at: Date | string;
  schema_version: number | null; is_test: boolean; payload: Record<string, unknown>; payload_text?: string | null;
}

const iso = (d: Date | string) => new Date(d).toISOString();

/** One JSON Lines record: metadata envelope plus the payload exactly as received (when recorded). */
export function jsonlLine(slug: string, r: RawRow): string {
  const envelope = { event: slug, device_id: r.device_key, message_id: r.message_id, measured_at: iso(r.measured_at), received_at: iso(r.received_at), schema_version: r.schema_version, is_test: r.is_test };
  return `{"envelope":${JSON.stringify(envelope)},"payload":${r.payload_text ?? JSON.stringify(r.payload)}}\n`;
}

export const CSV_ENVELOPE = ['event', 'device_id', 'message_id', 'measured_at', 'received_at', 'schema_version', 'is_test'];

export function csvHeader(fields: string[]): string {
  return csvRow([...CSV_ENVELOPE, ...fields, 'extra_json']);
}

/** Schema fields as columns; anything else in the payload goes to extra_json. */
export function csvValues(slug: string, fields: string[], r: RawRow): unknown[] {
  const known = new Set([...fields, ...ENVELOPE_KEYS]);
  const p = r.payload ?? {};
  const extra = Object.fromEntries(Object.entries(p).filter(([k]) => !known.has(k)));
  return [slug, r.device_key, r.message_id, iso(r.measured_at), iso(r.received_at), r.schema_version, r.is_test, ...fields.map((f) => p[f]), Object.keys(extra).length ? extra : ''];
}

export function csvLine(slug: string, fields: string[], r: RawRow): string {
  return csvRow(csvValues(slug, fields, r));
}
