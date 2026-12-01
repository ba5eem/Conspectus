import type { ContainerCreateOptions } from 'dockerode';
import { eventLabels, type EventResourceNames } from '#shared/names.ts';

/**
 * Pure builders for every Docker object the orchestrator creates. The only inputs are
 * trusted config (allowlisted images), server-generated ids/names and a server-generated
 * password. No user-supplied event field can reach these specs (tested in tests/unit/specs.test.ts).
 */
export interface SpecInput {
  eventId: string;
  names: EventResourceNames;
  dbPassword: string;
  dbImage: string;
  workerImage: string;
}

const MB = 1024 * 1024;
export const EVENT_DB_MEMORY = 192 * MB;
export const EVENT_WORKER_MEMORY = 128 * MB;
const SECOND_NS = 1_000_000_000;

const logConfig = { Type: 'json-file', Config: { 'max-size': '5m', 'max-file': '2' } };

export function networkSpec(i: SpecInput) {
  // internal: no route to the outside world; only the event's containers and the API join it.
  return { Name: i.names.network, Driver: 'bridge', Internal: true, Labels: eventLabels(i.eventId, 'network') };
}

export function volumeSpec(i: SpecInput) {
  return { Name: i.names.volume, Labels: eventLabels(i.eventId, 'volume') };
}

export function dbContainerSpec(i: SpecInput): ContainerCreateOptions {
  return {
    name: i.names.db,
    Image: i.dbImage,
    Env: ['POSTGRES_USER=event', `POSTGRES_PASSWORD=${i.dbPassword}`, 'POSTGRES_DB=event'],
    Cmd: [
      'postgres', '-c', 'shared_buffers=32MB', '-c', 'max_connections=20', '-c', 'work_mem=2MB',
      '-c', 'maintenance_work_mem=16MB', '-c', 'effective_cache_size=64MB', '-c', 'wal_buffers=1MB',
      '-c', 'max_wal_size=256MB', '-c', 'synchronous_commit=on',
    ],
    Labels: eventLabels(i.eventId, 'db'),
    Healthcheck: {
      // -h 127.0.0.1: the temporary initdb server listens on the unix socket only, so this
      // reports healthy only once the real server is up.
      Test: ['CMD-SHELL', 'pg_isready -h 127.0.0.1 -U event -d event'],
      Interval: SECOND_NS, Timeout: 3 * SECOND_NS, Retries: 90, StartPeriod: 2 * SECOND_NS,
    },
    HostConfig: {
      Memory: EVENT_DB_MEMORY,
      MemorySwap: EVENT_DB_MEMORY,
      NanoCpus: SECOND_NS, // 1 CPU
      PidsLimit: 100,
      NetworkMode: i.names.network,
      Mounts: [{ Type: 'volume', Source: i.names.volume, Target: '/var/lib/postgresql/data' }],
      RestartPolicy: { Name: 'unless-stopped' },
      SecurityOpt: ['no-new-privileges:true'],
      CapDrop: ['ALL'],
      // Minimum set for the postgres entrypoint (chown data dir, drop to the postgres user).
      CapAdd: ['CHOWN', 'DAC_OVERRIDE', 'FOWNER', 'SETGID', 'SETUID'],
      ShmSize: 64 * MB,
      LogConfig: logConfig,
    },
  };
}

export function workerContainerSpec(i: SpecInput): ContainerCreateOptions {
  return {
    name: i.names.worker,
    Image: i.workerImage,
    User: 'node',
    Cmd: ['node', 'services/event-worker/src/main.ts'],
    Env: [
      `EVENT_DATABASE_URL=postgres://event:${encodeURIComponent(i.dbPassword)}@${i.names.db}:5432/event`,
      `EVENT_ID=${i.eventId}`,
      'NODE_OPTIONS=--disable-warning=ExperimentalWarning',
    ],
    Labels: eventLabels(i.eventId, 'worker'),
    Healthcheck: { Test: ['CMD', 'test', '-f', '/tmp/ready'], Interval: SECOND_NS, Timeout: 2 * SECOND_NS, Retries: 120 },
    HostConfig: {
      Memory: EVENT_WORKER_MEMORY,
      MemorySwap: EVENT_WORKER_MEMORY,
      NanoCpus: SECOND_NS / 2,
      PidsLimit: 64,
      NetworkMode: i.names.network,
      ReadonlyRootfs: true,
      Tmpfs: { '/tmp': 'rw,noexec,nosuid,size=16m' },
      RestartPolicy: { Name: 'unless-stopped' },
      SecurityOpt: ['no-new-privileges:true'],
      CapDrop: ['ALL'],
      LogConfig: logConfig,
    },
  };
}
