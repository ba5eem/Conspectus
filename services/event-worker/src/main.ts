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
const sql = postgres(url, { max: 2, onnotice: () => {}, connect_timeout: 10 });
// Archives run beside telemetry processing on their own pool, so a long export never stalls the map (ADR 0015).
const archivePool = postgres(url, { max: 2, onnotice: () => {}, connect_timeout: 10 });
let archiveRunning: Promise<void> | null = null;
let lastArchiveCheck = 0;
let lastHousekeeping = 0;
let lastOfflineCheck = 0;
let stopping = false;

for (const sig of ['SIGTERM', 'SIGINT'] as const) process.on(sig, () => { stopping = true; });

// The worker container starts while the database is still initialising (S27), so retry for up to 2 minutes.
const dbWaitUntil = Date.now() + 120_000;
for (let attempt = 1; ; attempt++) {
  try {
    const ran = await runMigrations(sql, fileURLToPath(new URL('../migrations', import.meta.url)));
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

while (!stopping) {
  try {
    const now = Date.now();
    if (!archiveRunning && now - lastArchiveCheck > 1000) {
      lastArchiveCheck = now;
      const job = await claimArchive(sql);
      if (job) archiveRunning = runArchive(archivePool, job).finally(() => { archiveRunning = null; });
    }
    if (now - lastHousekeeping > 60_000) { lastHousekeeping = now; await archiveHousekeeping(sql); }
    // Offline rules are time-driven (no message arrives to trigger them), ADR 0027.
    if (now - lastOfflineCheck > 5_000) { lastOfflineCheck = now; await evaluateOfflineRules(sql); }
    const n = await processBatch(sql);
    // Analytics only run when there is no telemetry backlog (ADR 0013). A report waits while an archive is being
    // built: together they exceeded the worker's 128 MiB on 100k messages and it was OOM-killed (S27, ADR 0033).
    // Reports run inline, so an archive can't start during a report either.
    if (n === 0 && !(await runPendingAnalytics(sql)) && (archiveRunning || !(await runPendingReport(sql)))) await sleep(300);
  } catch (err) {
    console.error('processing error:', (err as Error).message);
    await sleep(1000);
  }
}
await sql.end({ timeout: 2 });
await archivePool.end({ timeout: 2 });
