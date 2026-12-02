import { describe, expect, it } from 'vitest';
import { compareNumber, conditionHolds, isDelayed, LATE_ALERT_MS } from '../../services/event-worker/src/rules.ts';
import { canonicalJson, receiptKey, signReceipt, verifyReceipt } from '#shared/receipt.ts';
import { onlineWindowMs } from '../../apps/api/src/routes/research.ts';

describe('alert rule helpers (S21)', () => {
  it('compares numbers', () => {
    expect(compareNumber('<', 19.9, 20)).toBe(true);
    expect(compareNumber('<=', 20, 20)).toBe(true);
    expect(compareNumber('>', 20, 20)).toBe(false);
    expect(compareNumber('!=', 1, 2)).toBe(true);
    expect(compareNumber('??', 1, 1)).toBe(false);
  });
  it('evaluates string, enum and boolean conditions; absent fields are not evaluated', () => {
    expect(conditionHolds('=', 'MANUAL', 'MANUAL')).toBe(true);
    expect(conditionHolds('!=', 'AUTO', 'MANUAL')).toBe(true);
    expect(conditionHolds('contains', 'Sensor FAULT', 'fault')).toBe(true);
    expect(conditionHolds('not_contains', 'ok', 'fault')).toBe(true);
    expect(conditionHolds('is_true', true, null)).toBe(true);
    expect(conditionHolds('is_false', true, null)).toBe(false);
    expect(conditionHolds('is_true', 'yes', null)).toBeNull();
    expect(conditionHolds('=', undefined, 'x')).toBeNull();
    expect(conditionHolds('=', { a: 1 }, 'x')).toBeNull();
  });
  it('classifies delayed data by receipt − measurement against max(120 s, 3 × interval)', () => {
    const m = new Date('2026-12-07T10:00:00Z');
    expect(LATE_ALERT_MS).toBe(120_000);
    expect(isDelayed(m, new Date(m.getTime() + 119_000))).toBe(false);
    expect(isDelayed(m, new Date(m.getTime() + 121_000))).toBe(true);
    expect(isDelayed(m, new Date(m.getTime() + 500_000), 300)).toBe(false); // 3 × 300 s = 900 s allowance
  });
  it('online window: 3 intervals, at least 60 s, device overrides event, 5 min default', () => {
    expect(onlineWindowMs(null, null)).toBe(300_000);
    expect(onlineWindowMs(null, 5)).toBe(60_000);
    expect(onlineWindowMs(600, 5)).toBe(1_800_000);
  });
});

describe('signed deletion receipts (S20)', () => {
  const key = receiptKey(Buffer.alloc(32, 7));
  it('canonical JSON sorts keys recursively and is stable', () => {
    expect(canonicalJson({ b: 1, a: { d: [2, { z: 1, y: 2 }], c: null } })).toBe('{"a":{"c":null,"d":[2,{"y":2,"z":1}]},"b":1}');
  });
  it('signs, verifies, detects tampering and a wrong key; the key is deterministic per master key', () => {
    const r = signReceipt({ eventId: 'e1', steps: [{ step: 'x', verified: true }] }, key);
    expect(verifyReceipt(r, key.publicKeyPem)).toBe(true);
    expect(verifyReceipt({ ...r, eventId: 'e2' }, key.publicKeyPem)).toBe(false);
    expect(verifyReceipt(r, receiptKey(Buffer.alloc(32, 8)).publicKeyPem)).toBe(false);
    expect(receiptKey(Buffer.alloc(32, 7)).keyId).toBe(key.keyId);
    const { signature, ...unsigned } = r;
    expect(verifyReceipt(unsigned, key.publicKeyPem)).toBe(false);
    expect(signature.alg).toBe('Ed25519');
  });
});
