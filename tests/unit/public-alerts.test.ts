import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { PUBLIC_ALERT_POLICY, publicAlert, type PublicAlertInput } from '../../apps/api/src/public-alerts.ts';

/** Public alert disclosure policy (#57, ADR 0045). */
const ctx = {
  fields: new Set(['temp']),
  labels: new Map([['temp', 'Temperature']]),
  geofences: new Map([['g1', 'Harbour']]),
  visible: new Set(['buoy-1', 'buoy-2']),
};
const base: PublicAlertInput = { kind: 'threshold', deviceId: 'buoy-1', measuredAt: '2026-12-07T00:00:00Z', value: 31, field: 'temp', geofenceId: null, otherDeviceId: null };
const msg = (a: Partial<PublicAlertInput>) => publicAlert({ ...base, ...a }, ctx)?.message ?? null;

describe('public alert policy', () => {
  it('covers every alert kind the event database allows', () => {
    const dir = 'services/event-worker/migrations';
    let kinds: string[] = [];
    for (const f of readdirSync(dir).sort()) {
      const m = [...readFileSync(`${dir}/${f}`, 'utf8').matchAll(/alerts_kind_check\s+CHECK \(kind IN \(([^)]*)\)\)/g)].at(-1);
      if (m) kinds = [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]);
    }
    expect(kinds.length).toBeGreaterThan(5);
    // A new alert type must get an explicit public policy before it can appear on public pages.
    expect(kinds.filter((k) => !Object.hasOwn(PUBLIC_ALERT_POLICY, k))).toEqual([]);
  });

  it('unknown kinds are never shown', () => {
    expect(msg({ kind: 'brand_new_kind' })).toBeNull();
    expect(msg({ kind: 'constructor' })).toBeNull();
    expect(msg({ kind: '__proto__' })).toBeNull();
  });

  it('threshold and condition values appear only for disclosed fields, using the field recorded on the alert', () => {
    expect(msg({})).toBe('buoy-1: Temperature = 31');
    expect(msg({ field: 'secret', value: 9 })).toBe('Threshold alert on buoy-1');
    expect(msg({ kind: 'condition', field: 'secret', value: 9 })).toBe('Condition alert on buoy-1');
    // Alerts raised before the field was recorded (or whose rule was later edited) never reveal values.
    expect(msg({ field: null })).toBe('Threshold alert on buoy-1');
    expect(msg({ value: null })).toBe('Threshold alert on buoy-1');
  });

  it('never repeats the organiser-facing message, rule names or hidden devices', () => {
    const withStored = { ...base, message: 'buoy-1: secret = 9 (rule "private plan")' } as any;
    expect(publicAlert(withStored, ctx)!.message).not.toMatch(/secret|private plan/);
    expect(msg({ deviceId: 'participant-x' })).toBeNull();
    expect(msg({ kind: 'proximity', otherDeviceId: 'participant-x', value: 3 })).toBeNull();
    expect(msg({ kind: 'proximity', otherDeviceId: null })).toBeNull();
    expect(msg({ kind: 'proximity', otherDeviceId: 'buoy-2', value: 3 })).toBe('buoy-1 is near buoy-2');
  });

  it('geofence, offline and dwell alerts', () => {
    expect(msg({ kind: 'geofence_enter', geofenceId: 'g1' })).toBe('buoy-1 entered Harbour');
    expect(msg({ kind: 'geofence_exit', geofenceId: 'gone' })).toBe('buoy-1 exited a geofence');
    expect(msg({ kind: 'offline', value: 600 })).toBe('buoy-1 stopped reporting');
    expect(msg({ kind: 'dwell', value: 125.4 })).toBe('buoy-1 stayed in a zone for 125 s');
  });
});
