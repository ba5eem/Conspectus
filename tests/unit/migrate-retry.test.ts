import { describe, expect, it } from 'vitest';
import { isTransientStartupError, withStartupRetry } from '#shared/migrate.ts';

const err = (code: string) => Object.assign(new Error(code), { code });
const noSleep = async () => {};

/** One-shot migration while PostgreSQL is still starting (#71). */
describe('startup retry', () => {
  it('retries refused connections until the database accepts them', async () => {
    let n = 0;
    const r = await withStartupRetry(async () => { if (++n < 4) throw err('ECONNREFUSED'); return 'ok'; }, { sleep: noSleep, delayMs: 1 });
    expect([r, n]).toEqual(['ok', 4]);
  });
  it('treats "the database system is starting up" (57P03) as transient', () => {
    expect(isTransientStartupError(err('57P03'))).toBe(true);
    expect(isTransientStartupError(err('42P01'))).toBe(false);
    expect(isTransientStartupError(new Error('x'))).toBe(false);
  });
  it('does not retry real errors (bad password, SQL errors)', async () => {
    let n = 0;
    await expect(withStartupRetry(async () => { n++; throw err('28P01'); }, { sleep: noSleep })).rejects.toThrow('28P01');
    expect(n).toBe(1);
  });
  it('gives up at the deadline with the last error (the job exits non-zero)', async () => {
    let n = 0;
    await expect(withStartupRetry(async () => { n++; throw err('ECONNREFUSED'); }, { deadlineMs: 50, delayMs: 10 })).rejects.toThrow('ECONNREFUSED');
    expect(n).toBeGreaterThan(1);
    expect(n).toBeLessThan(10);
  });
});
