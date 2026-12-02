import type Docker from 'dockerode';
import { Registry, processMetrics } from '#shared/metrics.ts';
import { collectStats } from './stats.ts';

/**
 * Orchestrator metrics (ADR 0025), served at :3001/metrics on the control network only.
 * Lifecycle counters and durations are in-process (they reset when the orchestrator restarts;
 * the control DB keeps provision_ms/teardown_ms for history). Container figures come from the same
 * read-only, Conspectus-labelled snapshot as the admin dashboard; event containers are labelled by
 * component only, never by event ID, so the series stay few and carry no event identity.
 */
export const registry = new Registry();
processMetrics(registry, 'conspectus_orchestrator');

const DURATION_BUCKETS = [1, 2.5, 5, 10, 20, 30, 60, 120, 300];
export const provisionSeconds = registry.histogram('conspectus_event_provision_seconds', 'Time to provision an event stack (successful attempts).', [], DURATION_BUCKETS);
export const teardownSeconds = registry.histogram('conspectus_event_teardown_seconds', 'Time to destroy and verify removal of an event stack (successful attempts).', [], DURATION_BUCKETS);
export const lifecycleOps = registry.counter('conspectus_lifecycle_operations_total', 'Lifecycle operations by kind and outcome.', ['operation', 'outcome'])
  .init(...['provision', 'destroy'].flatMap((operation) => ['success', 'failure'].map((outcome) => ({ operation, outcome }))));
export const ticks = registry.counter('conspectus_orchestrator_tick_failures_total', 'Lifecycle loop iterations that failed.');

export function registerDockerMetrics(docker: Docker): void {
  // Gauges are collected concurrently: share one snapshot promise per scrape (collectStats also caches 5 s).
  let pending: { at: number; p: Promise<any> } | null = null;
  const stats = () => {
    if (!pending || Date.now() - pending.at > 2000) pending = { at: Date.now(), p: collectStats(docker) };
    return pending.p;
  };
  const component = (c: any) => (c.eventId ? `event-${c.component}` : c.component);
  const sumBy = (rows: any[], key: string) => {
    const out = new Map<string, number>();
    for (const c of rows) out.set(component(c), (out.get(component(c)) ?? 0) + c[key]);
    return out;
  };
  registry.gauge('conspectus_container_memory_bytes', 'Memory in use (excluding page cache) by Conspectus containers, summed per component.', ['component'], async (g) => {
    const s = await stats();
    g.reset();
    for (const [k, v] of sumBy(s.containers, 'memBytes')) g.set({ component: k }, v);
  });
  registry.gauge('conspectus_container_cpu_percent', 'CPU use of Conspectus containers, summed per component (100 = one core).', ['component'], async (g) => {
    const s = await stats();
    g.reset();
    for (const [k, v] of sumBy(s.containers, 'cpuPercent')) g.set({ component: k }, v);
  });
  registry.gauge('conspectus_containers_running', 'Running Conspectus containers per component.', ['component'], async (g) => {
    const s = await stats();
    g.reset();
    const counts = new Map<string, number>();
    for (const c of s.containers) counts.set(component(c), (counts.get(component(c)) ?? 0) + 1);
    for (const [k, v] of counts) g.set({ component: k }, v);
  });
  registry.gauge('conspectus_host_disk_free_bytes', 'Free disk space on the Docker host filesystem seen by the orchestrator.', [], async (g) => {
    const s = await stats();
    if (s.host.disk) g.set({}, s.host.disk.freeBytes);
  });
  registry.gauge('conspectus_host_disk_total_bytes', 'Total disk space on that filesystem.', [], async (g) => {
    const s = await stats();
    if (s.host.disk) g.set({}, s.host.disk.totalBytes);
  });
  registry.gauge('conspectus_host_memory_bytes', 'Memory available to Docker on the host.', [], async (g) => {
    const s = await stats();
    g.set({}, s.host.memTotalBytes);
  });
}
