import { describe, expect, it } from 'vitest';
import { ipAllowed, normalizeIp, parseCidr } from '../../apps/api/src/ipallow.ts';

describe('IP allowlists (ADR 0018)', () => {
  it('parses and canonicalizes addresses and ranges', () => {
    expect(parseCidr('10.0.0.0/8')).toBe('10.0.0.0/8');
    expect(parseCidr(' 203.0.113.7 ')).toBe('203.0.113.7/32');
    expect(parseCidr('2001:DB8::/32')).toBe('2001:db8::/32');
    for (const bad of ['10.0.0.0/33', '10.0.0/8', 'example.com', '1.2.3.4/8/1', '1.2.3.4/x', '::1/129', '']) expect(parseCidr(bad), bad).toBeNull();
  });
  it('matches IPv4, IPv4-mapped IPv6 and IPv6; empty list allows all; garbage is denied', () => {
    expect(ipAllowed('1.2.3.4', [])).toBe(true);
    expect(ipAllowed('10.1.2.3', ['10.0.0.0/8'])).toBe(true);
    expect(ipAllowed('::ffff:10.1.2.3', ['10.0.0.0/8'])).toBe(true);
    expect(ipAllowed('11.0.0.1', ['10.0.0.0/8', '192.168.1.5/32'])).toBe(false);
    expect(ipAllowed('192.168.1.5', ['10.0.0.0/8', '192.168.1.5/32'])).toBe(true);
    expect(ipAllowed('2001:db8::1', ['2001:db8::/32'])).toBe(true);
    expect(ipAllowed('2001:db9::1', ['2001:db8::/32'])).toBe(false);
    expect(ipAllowed('not-an-ip', ['0.0.0.0/0'])).toBe(false);
    expect(ipAllowed(undefined, ['0.0.0.0/0'])).toBe(false);
    expect(normalizeIp('::ffff:172.20.0.5')).toBe('172.20.0.5');
  });
});
