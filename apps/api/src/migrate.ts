import postgres from 'postgres';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '#shared/config.ts';
import { runMigrations, withStartupRetry } from '#shared/migrate.ts';

const cfg = loadConfig();
const sql = postgres(cfg.databaseUrl, { max: 1, onnotice: () => {} });
try {
  // Bounded retry while PostgreSQL finishes starting (#71); success is reported only after the schema is applied.
  await withStartupRetry(() => sql`SELECT 1`, { deadlineMs: 60_000, log: (m) => console.log(m) });
  const ran = await runMigrations(sql, fileURLToPath(new URL('../migrations', import.meta.url)));
  console.log(ran.length ? `applied migrations: ${ran.join(', ')}` : 'control DB up to date');
} finally {
  await sql.end();
}
