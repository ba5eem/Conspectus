import { describe, expect, it } from 'vitest';
import { validateSlug, RESERVED_SLUGS } from '#shared/config.ts';

describe('slug validation', () => {
  it('accepts normal slugs', () => {
    expect(validateSlug('coastal-research')).toBeNull();
    expect(validateSlug('abc')).toBeNull();
  });
  it('rejects reserved slugs from shared config', () => {
    for (const s of ['www', 'api', 'admin', 'demo', 'status', 'mqtt']) {
      expect(RESERVED_SLUGS.has(s)).toBe(true);
      expect(validateSlug(s)).toMatch(/reserved/);
    }
  });
  it('rejects malformed slugs', () => {
    for (const s of ['A', 'ab', '-abc', 'abc-', 'a_b_c', 'a--b', 'x'.repeat(41), 'ünï']) {
      expect(validateSlug(s)).not.toBeNull();
    }
  });
});
