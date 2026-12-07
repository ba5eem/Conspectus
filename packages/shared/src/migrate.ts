import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Sql } from 'postgres';

const TRANSIENT_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'ENOTFOUND', 'CONNECT_TIMEOUT', '57P03' /* cannot_connect_now */]);

/** Errors that mean "the database is still starting", worth retrying in a one-shot startup job. */
export function isTransientStartupError(e: unknown): boolean {
  const code = (e as { code?: string } | null)?.code;
  return typeof code === 'string' && TRANSIENT_CODES.has(code);
}

/**
 * Runs fn, retrying transient connection errors with a fixed delay until a deadline (#71). Any other
 * error, or the deadline, rethrows the last error: the job then exits non-zero.
 */
export async function withStartupRetry<T>(fn: () => Promise<T>, o: { deadlineMs?: number; delayMs?: number; log?: (m: string) => void; sleep?: (ms: number) => Promise<void> } = {}): Promise<T> {
  const deadline = Date.now() + (o.deadlineMs ?? 60_000);
  const delay = o.delayMs ?? 1000;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let attempt = 1; ; attempt++) {
    try { return await fn(); }
    catch (e) {
      if (!isTransientStartupError(e) || Date.now() + delay > deadline) throw e;
      o.log?.(`database not ready (${(e as { code: string }).code}); retry ${attempt} in ${delay} ms`);
      await sleep(delay);
    }
  }
}

/** Applies *.sql files in lexical order, once each, inside a transaction per file. */
export async function runMigrations(sql: Sql, dir: string): Promise<string[]> {
  await sql`CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`;
  // Serialize concurrent runners.
  await sql`SELECT pg_advisory_lock(727274)`;
  try {
    const applied = new Set((await sql<{ name: string }[]>`SELECT name FROM schema_migrations`).map((r) => r.name));
    const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
    const ran: string[] = [];
    for (const f of files) {
      if (applied.has(f)) continue;
      const body = await readFile(join(dir, f), 'utf8');
      await sql.begin(async (tx) => {
        await tx.unsafe(body);
        await tx`INSERT INTO schema_migrations (name) VALUES (${f})`;
      });
      ran.push(f);
    }
    return ran;
  } finally {
    await sql`SELECT pg_advisory_unlock(727274)`;
  }
}
