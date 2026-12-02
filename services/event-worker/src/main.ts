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

for (let attempt = 1; ; attempt++) {
  try {
    const ran = await runMigrations(sql, fileURLToPath(new URL('../migrations', import.meta.url)));
    console.log(`event schema ready (${ran.length} migrations applied)`);
    break;
  } catch (err) {
    if (attempt >= 30) throw err;
    console.log(`waiting for event database (${(err as Error).message})`);
    await sleep(1000);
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
    // Analytics only run when there is no telemetry backlog (ADR 0013).
    if (n === 0 && !(await runPendingAnalytics(sql)) && !(await runPendingReport(sql))) await sleep(300);
  } catch (err) {
    console.error('processing error:', (err as Error).message);
    await sleep(1000);
  }
}
await sql.end({ timeout: 2 });
await archivePool.end({ timeout: 2 });
