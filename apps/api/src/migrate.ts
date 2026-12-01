import postgres from 'postgres';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '#shared/config.ts';
import { runMigrations } from '#shared/migrate.ts';

const cfg = loadConfig();
const sql = postgres(cfg.databaseUrl, { max: 1, onnotice: () => {} });
try {
  const ran = await runMigrations(sql, fileURLToPath(new URL('../migrations', import.meta.url)));
  console.log(ran.length ? `applied migrations: ${ran.join(', ')}` : 'control DB up to date');
} finally {
  await sql.end();
}
