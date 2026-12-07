import type { Sql } from 'postgres';
import { randomToken } from '#shared/crypto.ts';
import type { Ctx } from './context.ts';

/**
 * Retention for authentication records (#69). Expired sessions can never authenticate again and expired
 * sign-in codes can never be used, so they are deleted: sessions once expired, codes 24 hours after they
 * expire (a short window to investigate sign-in problems). Deletion is bounded: at most `batch` rows per
 * statement and `maxBatches` statements per run, so one run never holds long locks; the next run continues.
 * Active sessions and unexpired codes are never touched, and repeated runs are idempotent.
 */
export const AUTH_RETENTION = { codeGrace: '24 hours', batch: 1000, maxBatches: 20, intervalMs: 3600_000 } as const;

export async function purgeExpiredAuth(sql: Sql, o: { batch?: number; maxBatches?: number } = {}): Promise<{ sessions: number; codes: number }> {
  const batch = o.batch ?? AUTH_RETENTION.batch;
  const maxBatches = o.maxBatches ?? AUTH_RETENTION.maxBatches;
  let sessions = 0, codes = 0;
  for (let i = 0; i < maxBatches; i++) {
    const r = await sql`DELETE FROM sessions WHERE token_hash IN (SELECT token_hash FROM sessions WHERE expires_at < now() ORDER BY expires_at LIMIT ${batch}) RETURNING 1`;
    sessions += r.length;
    if (r.length < batch) break;
  }
  for (let i = 0; i < maxBatches; i++) {
    const r = await sql`DELETE FROM login_codes WHERE id IN (SELECT id FROM login_codes WHERE expires_at < now() - ${AUTH_RETENTION.codeGrace}::interval ORDER BY expires_at LIMIT ${batch}) RETURNING 1`;
    codes += r.length;
    if (r.length < batch) break;
  }
  return { sessions, codes };
}

/** Hourly cleanup; one API process at a time (Redis lock). */
export function startAuthRetention(ctx: Ctx, log: { info: (o: object, m: string) => void; warn: (o: object, m: string) => void }): () => void {
  const me = randomToken(8);
  const run = async () => {
    try {
      if (!(await ctx.redis.set('retention:auth:lock', me, 'PX', 600_000, 'NX'))) return;
      const n = await purgeExpiredAuth(ctx.sql);
      if (n.sessions || n.codes) log.info(n, 'expired authentication records removed');
    } catch (e) {
      log.warn({ err: (e as Error).message }, 'auth retention failed');
    }
  };
  const first = setTimeout(() => void run(), 60_000);
  const t = setInterval(() => void run(), AUTH_RETENTION.intervalMs);
  first.unref(); t.unref();
  return () => { clearTimeout(first); clearInterval(t); };
}
