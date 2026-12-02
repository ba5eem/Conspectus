import postgres from 'postgres';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { runMigrations } from '#shared/migrate.ts';
import { processBatch } from './processor.ts';
import { evaluateOfflineRules } from './rules.ts';
import { failInterruptedRuns, runPendingAnalytics } from './analytics.ts';
import { failInterruptedReports, runPendingReport } from './report.ts';
import { archiveHousekeeping, claimArchive, runArchive } from './archive.ts';

const url = process.env.EVENT_DATABASE_URL;
if (!url) throw new Error('EVENT_DATABASE_URL is required');
const sql = postgres(url, { max: 2, onnotice: () => {}, connect_timeout: 10, connection: { application_name: 'conspectus-worker' } });
// Archives run beside telemetry processing on their own pool, so a long export never stalls the map (ADR 0015).
const archivePool = postgres(url, { max: 2, idle_timeout: 60, onnotice: () => {}, connect_timeout: 10, connection: { application_name: 'conspectus-worker-archive' } });
/**
 * Heavy jobs (analytics, report, archive) run on their own single connection, closed when the job ends (S27
 * follow-up, ADR 0035). A PostgreSQL backend keeps memory it has freed for as long as it lives; with long-lived
 * pool connections, an archive's analytics backend still held ~90 MiB while its report backend grew, and the
 * event database (256 MiB) was OOM-killed on a full free-tier event. One backend per job runs its queries one
 * after another, reuses its own freed memory, and returns it to the system when the job ends.
 */
async function withJobConnection<T>(fn: (db: postgres.Sql) => Promise<T>): Promise<T> {
  const db = postgres(url!, { max: 1, onnotice: () => {}, connect_timeout: 10, connection: { application_name: 'conspectus-worker-job' } });
  try { return await fn(db); } finally { await db.end({ timeout: 5 }).catch(() => {}); }
}
let lastHousekeeping = 0;
let lastOfflineCheck = 0;
let stopping = false;

for (const sig of ['SIGTERM', 'SIGINT'] as const) process.on(sig, () => { stopping = true; });

// The worker container starts while the database is still initialising (S27), so retry for up to 2 minutes.
const dbWaitUntil = Date.now() + 120_000;
for (let attempt = 1; ; attempt++) {
  try {
    // On its own connection, closed afterwards (S27 follow-up, ADR 0035): creating PostGIS and the schema left
    // the backend holding ~81 MiB for the worker's lifetime, a third of the event database's memory.
    const ran = await withJobConnection((db) => runMigrations(db, fileURLToPath(new URL('../migrations', import.meta.url))));
    console.log(`event schema ready (${ran.length} migrations applied)`);
    break;
  } catch (err) {
    if (Date.now() > dbWaitUntil) throw err;
    if (attempt % 20 === 1) console.log(`waiting for event database (${(err as Error).message})`);
    await sleep(250);
  }
}
await failInterruptedRuns(sql);
await failInterruptedReports(sql);
await archiveHousekeeping(sql, true);
writeFileSync('/tmp/ready', String(Date.now()));

/**
 * Heavy jobs run in the background, one at a time (S27 follow-up, ADR 0035): analytics, reports and archives
 * share one slot, so two heavy database backends never coexist, and telemetry processing keeps going while a
 * job runs (on a full free-tier event analytics takes about a minute, which used to freeze the live map).
 * Analytics and reports start only when there is no telemetry backlog (ADR 0013); archives start any time.
 */
let heavyRunning: Promise<void> | null = null;
let lastHeavyCheck = 0;
async function nextHeavyJob(backlog: boolean): Promise<boolean> {
  if (!backlog && (await runPendingAnalytics(sql, withJobConnection))) return true;
  if (!backlog && (await runPendingReport(sql, withJobConnection))) return true;
  const job = await claimArchive(sql);
  if (job) { await withJobConnection((heavy) => runArchive(archivePool, heavy, job)); return true; }
  return false;
}

let backlog = false;
while (!stopping) {
  try {
    const now = Date.now();
    if (!heavyRunning && now - lastHeavyCheck > 1000) {
      lastHeavyCheck = now;
      heavyRunning = nextHeavyJob(backlog).then(() => {}, (e) => console.error('job error:', (e as Error).message)).finally(() => { heavyRunning = null; });
    }
    if (now - lastHousekeeping > 60_000) { lastHousekeeping = now; await archiveHousekeeping(sql); }
    // Offline rules are time-driven (no message arrives to trigger them), ADR 0027.
    if (now - lastOfflineCheck > 5_000) { lastOfflineCheck = now; await evaluateOfflineRules(sql); }
    const n = await processBatch(sql);
    backlog = n > 0;
    if (n === 0) await sleep(300);
  } catch (err) {
    console.error('processing error:', (err as Error).message);
    await sleep(1000);
  }
}
if (heavyRunning) await Promise.race([heavyRunning, sleep(5000)]);
await sql.end({ timeout: 2 });
await archivePool.end({ timeout: 2 });
