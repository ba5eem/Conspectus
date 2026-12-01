import { describe, expect, it } from 'vitest';
import { DEMO_SCENARIOS } from '#shared/demo.ts';
import { telemetrySchemaDef, validateMessage } from '#shared/telemetry.ts';

describe('demo scenarios (ADR 0021)', () => {
  it('are valid, bounded and produce schema-valid, continuous telemetry', () => {
    expect(DEMO_SCENARIOS.map((s) => s.id)).toEqual(['drones', 'environment', 'robots', 'search-rescue']);
    for (const s of DEMO_SCENARIOS) {
      const def = telemetrySchemaDef.parse({ ...s.schema, additionalFields: 'keep' });
      expect(s.devices.length).toBeLessThanOrEqual(8);
      const t = Date.parse('2026-12-01T10:00:00Z');
      for (let i = 0; i < s.devices.length; i++) {
        const a = s.sample(i, t);
        const v = validateMessage(def, { message_id: 'x', timestamp: new Date(t).toISOString(), ...a }, new Date(t));
        expect(v.errors, `${s.id} device ${i}`).toEqual([]);
        // 5 s later the device has moved only a short distance (continuous track).
        const b = s.sample(i, t + 5000);
        const dLat = Math.abs(Number(b.latitude) - Number(a.latitude));
        expect(dLat).toBeLessThan(0.001);
      }
      expect(s.sample(0, t)).toEqual(s.sample(0, t)); // deterministic
    }
  });
});
