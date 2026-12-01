import type Docker from 'dockerode';
import { setTimeout as sleep } from 'node:timers/promises';
import { LABEL_EVENT, eventResourceNames, type EventResourceNames } from '#shared/names.ts';
import { dbContainerSpec, networkSpec, volumeSpec, workerContainerSpec, type SpecInput } from './specs.ts';

const isNotFound = (e: unknown) => (e as { statusCode?: number }).statusCode === 404;

export interface ReceiptStep { step: string; resource: string; ok: boolean; verified: boolean; at: string; detail?: string }

export class EventInfra {
  docker: Docker;
  composeProject: string;
  constructor(docker: Docker, composeProject: string) {
    this.docker = docker;
    this.composeProject = composeProject;
  }

  async apiContainerIds(): Promise<string[]> {
    const list = await this.docker.listContainers({
      filters: { label: [`com.docker.compose.project=${this.composeProject}`, 'io.conspectus.role=api'] },
    });
    return list.map((c) => c.Id);
  }

  private async exists(kind: 'container' | 'network' | 'volume', name: string): Promise<boolean> {
    try {
      if (kind === 'container') await this.docker.getContainer(name).inspect();
      else if (kind === 'network') await this.docker.getNetwork(name).inspect();
      else await this.docker.getVolume(name).inspect();
      return true;
    } catch (e) {
      if (isNotFound(e)) return false;
      throw e;
    }
  }

  private async waitHealthy(name: string, timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const info = await this.docker.getContainer(name).inspect();
      if (info.State.Health?.Status === 'healthy') return;
      if (info.State.Status === 'exited' || info.State.Status === 'dead') throw new Error(`${name} exited (code ${info.State.ExitCode})`);
      await sleep(500);
    }
    throw new Error(`${name} not healthy after ${timeoutMs} ms`);
  }

  private async ensureContainer(spec: ReturnType<typeof dbContainerSpec>): Promise<void> {
    const name = spec.name!;
    if (!(await this.exists('container', name))) await this.docker.createContainer(spec);
    const info = await this.docker.getContainer(name).inspect();
    if (!info.State.Running) await this.docker.getContainer(name).start();
  }

  /** Attach every API container to the event network (idempotent). */
  async attachApi(names: EventResourceNames): Promise<void> {
    const net = this.docker.getNetwork(names.network);
    const info = await net.inspect();
    const attached = new Set(Object.keys(info.Containers ?? {}));
    for (const id of await this.apiContainerIds()) {
      if (!attached.has(id)) await net.connect({ Container: id });
    }
  }

  /** Idempotent provisioning; every step first checks for the existing resource by name. */
  async provision(input: SpecInput): Promise<Record<string, string>> {
    const { names } = input;
    if (!(await this.exists('network', names.network))) await this.docker.createNetwork(networkSpec(input));
    if (!(await this.exists('volume', names.volume))) await this.docker.createVolume(volumeSpec(input));
    await this.ensureContainer(dbContainerSpec(input));
    await this.waitHealthy(names.db, 120_000);
    await this.ensureContainer(workerContainerSpec(input));
    await this.waitHealthy(names.worker, 90_000);
    await this.attachApi(names);
    return { network: names.network, volume: names.volume, db: names.db, worker: names.worker };
  }

  /** Removes the event's resources and verifies each one is gone. */
  async destroy(shortId: string): Promise<ReceiptStep[]> {
    const names = eventResourceNames(shortId);
    const steps: ReceiptStep[] = [];
    const record = async (step: string, kind: 'container' | 'network' | 'volume', resource: string, op: () => Promise<unknown>) => {
      let detail: string | undefined;
      try {
        await op();
      } catch (e) {
        if (!isNotFound(e)) detail = (e as Error).message;
      }
      const verified = !(await this.exists(kind, resource));
      steps.push({ step, resource, ok: verified, verified, at: new Date().toISOString(), ...(detail ? { detail } : {}) });
    };

    // Detach API containers first so no pooled connection outlives the event.
    try {
      const info = await this.docker.getNetwork(names.network).inspect();
      for (const id of Object.keys(info.Containers ?? {})) {
        await this.docker.getNetwork(names.network).disconnect({ Container: id, Force: true }).catch(() => {});
      }
    } catch (e) {
      if (!isNotFound(e)) throw e;
    }
    await record('stop and remove event worker', 'container', names.worker, () => this.docker.getContainer(names.worker).remove({ force: true }));
    await record('stop and remove event database container', 'container', names.db, () => this.docker.getContainer(names.db).remove({ force: true, v: false }));
    await record('remove research data volume (database files)', 'volume', names.volume, () => this.docker.getVolume(names.volume).remove());
    await record('remove event network', 'network', names.network, () => this.docker.getNetwork(names.network).remove());
    return steps;
  }

  /** Event ids that currently own any labelled Docker resource. */
  async listEventResources(): Promise<Map<string, { containers: string[]; networks: string[]; volumes: string[] }>> {
    const filters = { label: [LABEL_EVENT] };
    const out = new Map<string, { containers: string[]; networks: string[]; volumes: string[] }>();
    const get = (id: string) => {
      let v = out.get(id);
      if (!v) { v = { containers: [], networks: [], volumes: [] }; out.set(id, v); }
      return v;
    };
    for (const c of await this.docker.listContainers({ all: true, filters })) get(c.Labels[LABEL_EVENT]).containers.push(c.Names[0]?.replace(/^\//, '') ?? c.Id);
    for (const n of await this.docker.listNetworks({ filters })) get(n.Labels?.[LABEL_EVENT] ?? '').networks.push(n.Name);
    const vols = await this.docker.listVolumes({ filters });
    for (const v of vols.Volumes ?? []) get(v.Labels?.[LABEL_EVENT] ?? '').volumes.push(v.Name);
    return out;
  }

  async containerRunning(name: string): Promise<boolean> {
    try {
      return (await this.docker.getContainer(name).inspect()).State.Running;
    } catch (e) {
      if (isNotFound(e)) return false;
      throw e;
    }
  }
}
