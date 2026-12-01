import { BlockList, isIP } from 'node:net';

/**
 * IP/CIDR allowlists (ADR 0018). Client addresses come from the socket, or from X-Forwarded-For /
 * PROXY protocol only when the immediate peer is the trusted reverse proxy (ADR 0011).
 * An empty list means no restriction.
 */
export const MAX_CIDRS = 50;

export function normalizeIp(ip: string | undefined | null): string {
  if (!ip) return '';
  const s = ip.trim();
  return s.startsWith('::ffff:') && isIP(s.slice(7)) === 4 ? s.slice(7) : s;
}

/** Validates and canonicalizes "1.2.3.4", "10.0.0.0/8", "2001:db8::/32". Returns null when invalid. */
export function parseCidr(input: string): string | null {
  const s = input.trim();
  const [addr, len, extra] = s.split('/');
  if (extra !== undefined) return null;
  const type = isIP(addr);
  if (!type) return null;
  const max = type === 4 ? 32 : 128;
  const prefix = len === undefined ? max : Number(len);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > max || (len !== undefined && !/^\d{1,3}$/.test(len))) return null;
  return `${addr.toLowerCase()}/${prefix}`;
}

const cache = new Map<string, BlockList>();
function listFor(cidrs: string[]): BlockList {
  const key = cidrs.join(',');
  let bl = cache.get(key);
  if (!bl) {
    bl = new BlockList();
    for (const c of cidrs) {
      const [addr, len] = c.split('/');
      bl.addSubnet(addr, Number(len), isIP(addr) === 4 ? 'ipv4' : 'ipv6');
    }
    if (cache.size > 500) cache.clear();
    cache.set(key, bl);
  }
  return bl;
}

export function ipAllowed(ip: string | undefined | null, cidrs: string[] | null | undefined): boolean {
  if (!cidrs || cidrs.length === 0) return true;
  const a = normalizeIp(ip);
  const type = isIP(a);
  if (!type) return false;
  return listFor(cidrs).check(a, type === 4 ? 'ipv4' : 'ipv6');
}
