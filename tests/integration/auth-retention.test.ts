import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { purgeExpiredAuth } from '../../apps/api/src/retention.ts';
import { client, login } from '../helpers.ts';

/** Retention for expired sign-in records and sessions (#69). */
describe('auth retention', () => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 2, onnotice: () => {} });
  afterAll(async () => { await sql.end(); });
  const h = () => createHash('sha256').update(randomBytes(16)).digest('hex');

  it('removes expired sessions and long-expired codes, keeps active sign-ins, and is idempotent', async () => {
    const email = `retention-${randomBytes(3).toString('hex')}@example.test`;
    const c = client(await login(email));
    const [{ id: uid }] = await sql`SELECT id FROM users WHERE email = ${email}`;
    const expired = [h(), h(), h()];
    for (const t of expired) await sql`INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (${t}, ${uid}, now() - interval '1 minute')`;
    const future = h();
    await sql`INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (${future}, ${uid}, now() + interval '1 day')`;
    const [old] = await sql`INSERT INTO login_codes (email, code_hash, expires_at) VALUES (${email}, ${h()}, now() - interval '25 hours') RETURNING id`;
    const [recent] = await sql`INSERT INTO login_codes (email, code_hash, expires_at) VALUES (${email}, ${h()}, now() - interval '1 hour') RETURNING id`;
    const [live] = await sql`INSERT INTO login_codes (email, code_hash, expires_at) VALUES (${email}, ${h()}, now() + interval '10 minutes') RETURNING id`;

    // bounded: one row per statement, two statements per run, so it takes more than one run to finish
    const first = await purgeExpiredAuth(sql as any, { batch: 1, maxBatches: 2 });
    expect(first.sessions).toBeLessThanOrEqual(2);
    let total = first.sessions;
    for (let i = 0; i < 50; i++) { const r = await purgeExpiredAuth(sql as any, { batch: 1, maxBatches: 2 }); total += r.sessions; if (!r.sessions && !r.codes) break; }
    expect((await sql`SELECT count(*)::int AS n FROM sessions WHERE token_hash IN ${sql(expired)}`)[0].n).toBe(0);
    expect(total).toBeGreaterThanOrEqual(3);
    expect((await sql`SELECT token_hash FROM sessions WHERE token_hash = ${future}`)).toHaveLength(1);
    const codes = (await sql`SELECT id FROM login_codes WHERE id IN ${sql([old.id, recent.id, live.id])}`).map((r) => r.id);
    expect(codes.sort()).toEqual([recent.id, live.id].sort()); // only the code expired > 24 h ago is gone
    // the active sign-in still works, and a repeated run removes nothing more of ours
    expect((await c.get('/api/auth/me')).body.user.email).toBe(email);
    await purgeExpiredAuth(sql as any);
    expect((await sql`SELECT count(*)::int AS n FROM login_codes WHERE id IN ${sql([recent.id, live.id])}`)[0].n).toBe(2);
    expect((await c.get('/api/auth/me')).body.user.email).toBe(email);
  });
});
