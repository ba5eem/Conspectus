import type Docker from 'dockerode';
import { statfs } from 'node:fs/promises';

/**
 * Read-only resource snapshot for the platform admin dashboard (ADR 0019). Fixed, predefined
 * reads only (container stats, image/volume usage, VM disk): this is not a Docker management API.
 * Only Conspectus-labelled containers and volumes are reported.
 */
export interface ContainerStat { name: string; component: string; eventId: string | null; cpuPercent: number; memBytes: number; memLimit: number; netRxBytes: number; netTxBytes: number; netRxRate: number | null; netTxRate: number | null }

let last: { at: number; data: any } | null = null;
let prevNet = new Map<string, { at: number; rx: number; tx: number }>();
let dfCache: { at: number; data: any } | null = null;
let dfRunning: Promise<void> | null = null;

async function refreshDf(docker: Docker): Promise<void> {
  const df: any = await docker.df().catch(() => null);
  if (!df) return;
  const volumes = (df.Volumes ?? []).filter((v: any) => v.Labels?.['io.conspectus.managed'] === 'true' || v.Labels?.['com.docker.compose.project'] === 'conspectus')
    .map((v: any) => ({ name: v.Name, eventId: v.Labels?.['io.conspectus.event'] ?? null, bytes: v.UsageData?.Size ?? null }));
  const images = (df.Images ?? []).filter((i: any) => (i.RepoTags ?? []).some((t: string) => t.startsWith('conspectus/')))
    .map((i: any) => ({ tags: i.RepoTags, bytes: i.Size }));
  dfCache = { at: Date.now(), data: { volumes, images } };
}

export async function collectStats(docker: Docker): Promise<any> {
  if (last && Date.now() - last.at < 5000) return last.data;
  const info = await docker.info();
  const list = await docker.listContainers({ filters: { label: ['io.conspectus.managed=true'], status: ['running'] } });
  const now = Date.now();
  const nextNet = new Map<string, { at: number; rx: number; tx: number }>();
  const containers: ContainerStat[] = await Promise.all(list.map(async (c) => {
    const s: any = await docker.getContainer(c.Id).stats({ stream: false }).catch(() => null);
    const name = c.Names[0]?.replace(/^\//, '') ?? c.Id.slice(0, 12);
    const cpuDelta = (s?.cpu_stats?.cpu_usage?.total_usage ?? 0) - (s?.precpu_stats?.cpu_usage?.total_usage ?? 0);
    const sysDelta = (s?.cpu_stats?.system_cpu_usage ?? 0) - (s?.precpu_stats?.system_cpu_usage ?? 0);
    const ncpu = s?.cpu_stats?.online_cpus ?? info.NCPU ?? 1;
    const rx = Object.values<any>(s?.networks ?? {}).reduce((a, n) => a + (n.rx_bytes ?? 0), 0);
    const tx = Object.values<any>(s?.networks ?? {}).reduce((a, n) => a + (n.tx_bytes ?? 0), 0);
    const prev = prevNet.get(c.Id);
    nextNet.set(c.Id, { at: now, rx, tx });
    const dt = prev ? (now - prev.at) / 1000 : 0;
    return {
      name, component: c.Labels['io.conspectus.component'] ?? c.Labels['com.docker.compose.service'] ?? 'unknown', eventId: c.Labels['io.conspectus.event'] ?? null,
      cpuPercent: sysDelta > 0 ? Math.round((cpuDelta / sysDelta) * ncpu * 1000) / 10 : 0,
      memBytes: Math.max(0, (s?.memory_stats?.usage ?? 0) - (s?.memory_stats?.stats?.inactive_file ?? 0)), memLimit: s?.memory_stats?.limit ?? 0,
      netRxBytes: rx, netTxBytes: tx,
      netRxRate: prev && dt > 0 ? Math.max(0, Math.round((rx - prev.rx) / dt)) : null,
      netTxRate: prev && dt > 0 ? Math.max(0, Math.round((tx - prev.tx) / dt)) : null,
    };
  }));
  prevNet = nextNet;
  // Image/volume sizes come from `docker system df`, which scans every image and volume on the host
  // and can take tens of seconds; it is refreshed in the background and never blocks a response.
  if ((!dfCache || Date.now() - dfCache.at > 60_000) && !dfRunning) {
    dfRunning = refreshDf(docker).finally(() => { dfRunning = null; });
  }
  const fs = await statfs('/').catch(() => null);
  const data = {
    collectedAt: new Date().toISOString(),
    host: {
      cpus: info.NCPU, memTotalBytes: info.MemTotal, dockerVersion: info.ServerVersion, containersRunning: info.ContainersRunning,
      disk: fs ? { totalBytes: fs.blocks * fs.bsize, freeBytes: fs.bavail * fs.bsize } : null,
    },
    totals: {
      cpuPercent: Math.round(containers.reduce((a, c) => a + c.cpuPercent, 0) * 10) / 10,
      memBytes: containers.reduce((a, c) => a + c.memBytes, 0),
      netRxRate: containers.every((c) => c.netRxRate === null) ? null : containers.reduce((a, c) => a + (c.netRxRate ?? 0), 0),
      netTxRate: containers.every((c) => c.netTxRate === null) ? null : containers.reduce((a, c) => a + (c.netTxRate ?? 0), 0),
    },
    containers: containers.sort((a, b) => a.name.localeCompare(b.name)),
    storage: dfCache?.data ?? null, // null until the first background scan finishes
  };
  last = { at: Date.now(), data };
  return data;
}
