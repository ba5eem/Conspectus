import { describe, expect, it } from 'vitest';
import { lifecycleBudget, LIFECYCLE, waitFor, WaitAbort } from '../helpers.ts';

/** Test helpers for lifecycle-spanning tests (#79). */
describe('lifecycle wait helpers', () => {
  it('a definite failure stops the wait at once with the step-specific reason', async () => {
    const start = Date.now();
    await expect(waitFor(async () => { throw new WaitAbort('event failed: provisioning error X'); }, 10_000, 10, 'event e1 to reach active'))
      .rejects.toThrow('while waiting for event e1 to reach active: event failed: provisioning error X');
    expect(Date.now() - start).toBeLessThan(1000);
  });

  it('ordinary errors are retried until the step deadline and then reported', async () => {
    let n = 0;
    await expect(waitFor(async () => { n++; throw new Error('not yet'); }, 100, 10, 'thing')).rejects.toThrow('timed out waiting for thing: not yet');
    expect(n).toBeGreaterThan(2);
  });

  it('a test budget is the sum of its lifecycle steps, larger than any single step', () => {
    const b = lifecycleBudget({ provisions: 2, applies: 1, teardowns: 1 });
    expect(b).toBe(2 * LIFECYCLE.provisionMs + LIFECYCLE.applyMs + LIFECYCLE.teardownMs + LIFECYCLE.slackMs);
    expect(b).toBeGreaterThan(LIFECYCLE.provisionMs * 2);
  });
});
