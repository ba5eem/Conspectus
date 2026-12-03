import { describe, expect, it } from 'vitest';
import { extractSemantics, telemetrySchemaDef, validateMessage } from '#shared/telemetry.ts';
import { computeWindows, overlaps, phaseAt } from '#shared/lifecycle.ts';
import { decrypt, encrypt, safeEqualHex, sha256, shortId } from '#shared/crypto.ts';
import { csvCell, parseCsv } from '#shared/csv.ts';
import { createHash } from 'node:crypto';

const schema = telemetrySchemaDef.parse({
  fields: [
    { name: 'gps_lat', type: 'number', required: true },
    { name: 'gps_lon', type: 'number', required: true },
    { name: 'battery', type: 'integer', min: 0, max: 100 },
    { name: 'mode', type: 'string', enum: ['AUTO', 'MANUAL'] },
    { name: 'armed', type: 'boolean' },
    { name: 'meta', type: 'json' },
  ],
  mapping: { latitude: 'gps_lat', longitude: 'gps_lon', battery: 'battery' },
});
const base = { message_id: 'm1', timestamp: '2026-12-07T10:30:00Z', gps_lat: 10.3, gps_lon: 123.9 };
const now = new Date('2026-12-07T10:31:00Z');

describe('telemetry schema definitions', () => {
  it('maps custom field names to semantic latitude/longitude', () => {
    expect(extractSemantics(schema, { ...base, battery: 80 })).toEqual({ latitude: 10.3, longitude: 123.9, battery: 80 });
  });
  it('rejects bad definitions', () => {
    expect(telemetrySchemaDef.safeParse({ fields: [{ name: 'a', type: 'string' }], mapping: { latitude: 'a', longitude: 'a' } }).success).toBe(false);
    expect(telemetrySchemaDef.safeParse({ fields: [{ name: 'x', type: 'number' }], mapping: { latitude: 'x' } }).success).toBe(false);
    expect(telemetrySchemaDef.safeParse({ fields: [{ name: 'message_id', type: 'string' }] }).success).toBe(false);
    expect(telemetrySchemaDef.safeParse({ fields: [{ name: 'a', type: 'number' }, { name: 'a', type: 'number' }] }).success).toBe(false);
    expect(telemetrySchemaDef.safeParse({ fields: [{ name: 'bad name', type: 'number' }] }).success).toBe(false);
  });
  it('devices without GPS are valid (no mapping)', () => {
    const s = telemetrySchemaDef.parse({ fields: [{ name: 'temp', type: 'number' }] });
    expect(validateMessage(s, { message_id: 'x', timestamp: base.timestamp, temp: 3 }, now).ok).toBe(true);
    expect(extractSemantics(s, { temp: 3 })).toEqual({});
  });
});

describe('message validation', () => {
  it('accepts a valid message and keeps additional fields by default', () => {
    const v = validateMessage(schema, { ...base, battery: 50, mode: 'AUTO', armed: true, extra: 'kept' }, now);
    expect(v).toMatchObject({ ok: true, messageId: 'm1' });
    expect(v.measuredAt?.toISOString()).toBe('2026-12-07T10:30:00.000Z');
  });
  it('reports type, range, enum, required and envelope errors', () => {
    const v = validateMessage(schema, { timestamp: 'nope', gps_lat: 'x', battery: 101, mode: 'FAST', armed: 1 }, now);
    expect(v.ok).toBe(false);
    expect(v.errors.join('|')).toMatch(/message_id/);
    expect(v.errors.join('|')).toMatch(/timestamp/);
    expect(v.errors.join('|')).toMatch(/gps_lat: expected number/);
    expect(v.errors.join('|')).toMatch(/gps_lon: required/);
    expect(v.errors.join('|')).toMatch(/battery: 101 above maximum 100/);
    expect(v.errors.join('|')).toMatch(/mode: must be one of/);
    expect(v.errors.join('|')).toMatch(/armed: expected boolean/);
  });
  it('rejects out-of-range coordinates and far-future timestamps', () => {
    expect(validateMessage(schema, { ...base, gps_lat: 91 }, now).errors).toContain('latitude out of range [-90, 90]');
    expect(validateMessage(schema, { ...base, timestamp: '2026-12-07T11:00:00Z' }, now).errors[0]).toMatch(/future/);
  });
  it('rejects unknown fields when the schema says so', () => {
    const strict = telemetrySchemaDef.parse({ fields: [{ name: 't', type: 'number' }], additionalFields: 'reject' });
    expect(validateMessage(strict, { message_id: 'a', timestamp: base.timestamp, t: 1, zzz: 2 }, now).errors[0]).toMatch(/zzz: unknown field/);
  });
  it('bounds JSON fields', () => {
    expect(validateMessage(schema, { ...base, meta: { big: 'x'.repeat(5000) } }, now).ok).toBe(false);
  });
});

describe('lifecycle math', () => {
  const s = new Date('2026-01-10T00:00:00Z');
  const e = new Date('2026-01-12T00:00:00Z');
  it('computes provisioning and expiry windows', () => {
    const w = computeWindows(s, e, 7 * 86400, 48 * 3600);
    expect(w.provisionAt.toISOString()).toBe('2026-01-03T00:00:00.000Z');
    expect(w.expiresAt.toISOString()).toBe('2026-01-14T00:00:00.000Z');
  });
  it('detects overlap (half-open)', () => {
    expect(overlaps(s, e, new Date('2026-01-11T00:00:00Z'), new Date('2026-01-20T00:00:00Z'))).toBe(true);
    expect(overlaps(s, e, e, new Date('2026-01-20T00:00:00Z'))).toBe(false);
  });
  it('derives the live phase', () => {
    const x = new Date('2026-01-13T00:00:00Z');
    expect(phaseAt(new Date('2026-01-09T00:00:00Z'), s, e, x)).toBe('preflight');
    expect(phaseAt(new Date('2026-01-11T00:00:00Z'), s, e, x)).toBe('active');
    expect(phaseAt(new Date('2026-01-12T12:00:00Z'), s, e, x)).toBe('post_event');
    expect(phaseAt(x, s, e, x)).toBe('destroying');
  });
});

describe('crypto and csv helpers', () => {
  it('round-trips AES-GCM and detects tampering', () => {
    const key = createHash('sha256').update('k').digest();
    const enc = encrypt(key, 'secret-pw');
    expect(decrypt(key, enc)).toBe('secret-pw');
    expect(enc).not.toContain('secret');
    const [iv, tag, ct] = enc.split('.');
    expect(() => decrypt(key, [iv, tag, ct.slice(0, -2) + 'AA'].join('.'))).toThrow();
  });
  it('generates docker-safe short ids and compares hashes', () => {
    expect(shortId()).toMatch(/^[a-z0-9]{10}$/);
    expect(safeEqualHex(sha256('a'), sha256('a'))).toBe(true);
    expect(safeEqualHex(sha256('a'), sha256('b'))).toBe(false);
  });
  it('parses quoted CSV and escapes output', () => {
    expect(parseCsv('device_id,name\r\n"d,1","say ""hi"""\n\nd2,x\n')).toEqual([['device_id', 'name'], ['d,1', 'say "hi"'], ['d2', 'x']]);
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('=HYPERLINK(1)')).toBe("'=HYPERLINK(1)");
    expect(csvCell(-3.5)).toBe('-3.5');
    expect(csvCell('-2+3')).toBe("'-2+3"); // evaluates as a formula in spreadsheets (S28)
    expect(csvCell('-1e-5')).toBe('-1e-5');
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
  });
});
