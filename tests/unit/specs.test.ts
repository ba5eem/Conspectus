import { describe, expect, it } from 'vitest';
import { dbContainerSpec, networkSpec, volumeSpec, workerContainerSpec, type SpecInput } from '../../services/orchestrator/src/specs.ts';
import { eventResourceNames, eventLabels } from '#shared/names.ts';
import { compare } from '../../services/event-worker/src/processor.ts';

const input: SpecInput = {
  eventId: '6f1c2b8e-0c1a-4a43-9a51-1f1e2d3c4b5a',
  names: eventResourceNames('abc123xyz0'),
  dbPassword: 'pw',
  dbImage: 'conspectus/postgis:dev',
  workerImage: 'conspectus/app:dev',
};

describe('orchestration boundary (container specs)', () => {
  it('uses only allowlisted images and deterministic names', () => {
    expect(dbContainerSpec(input).Image).toBe('conspectus/postgis:dev');
    expect(workerContainerSpec(input).Image).toBe('conspectus/app:dev');
    expect(dbContainerSpec(input).name).toBe('cx-ev-abc123xyz0-db');
    expect(workerContainerSpec(input).name).toBe('cx-ev-abc123xyz0-worker');
  });
  it('never grants privileged mode, host mounts, host networking or extra capabilities', () => {
    for (const spec of [dbContainerSpec(input), workerContainerSpec(input)]) {
      const h = spec.HostConfig!;
      expect(h.Privileged).toBeUndefined();
      expect(h.Binds).toBeUndefined();
      expect(h.PortBindings).toBeUndefined();
      expect(h.NetworkMode).toBe('cx-ev-abc123xyz0-net');
      expect(h.CapDrop).toEqual(['ALL']);
      expect(h.SecurityOpt).toContain('no-new-privileges:true');
      expect(h.Memory).toBeGreaterThan(0);
      expect(h.PidsLimit).toBeGreaterThan(0);
      for (const m of h.Mounts ?? []) expect(m.Type).toBe('volume');
    }
    expect(dbContainerSpec(input).HostConfig!.CapAdd).toEqual(['CHOWN', 'DAC_OVERRIDE', 'FOWNER', 'SETGID', 'SETUID']);
    expect(workerContainerSpec(input).HostConfig!.CapAdd).toBeUndefined();
    expect(workerContainerSpec(input).HostConfig!.ReadonlyRootfs).toBe(true);
    expect(workerContainerSpec(input).User).toBe('node');
  });
  it('creates internal (no egress) networks with ownership labels', () => {
    expect(networkSpec(input)).toMatchObject({ Internal: true, Labels: { 'io.conspectus.managed': 'true', 'io.conspectus.event': input.eventId } });
    expect(volumeSpec(input).Labels['io.conspectus.component']).toBe('volume');
  });
  it('rejects anything but server-generated ids in names and labels', () => {
    for (const bad of ['../etc', 'ABC123XYZ0', 'abc; rm -rf', 'short', 'x'.repeat(11)]) expect(() => eventResourceNames(bad)).toThrow();
    expect(() => eventLabels('not-a-uuid', 'db')).toThrow();
  });
});

describe('threshold comparison', () => {
  it('supports the four operators', () => {
    expect(compare('>', 41, 40)).toBe(true);
    expect(compare('>=', 40, 40)).toBe(true);
    expect(compare('<', 39, 40)).toBe(true);
    expect(compare('<=', 41, 40)).toBe(false);
    expect(compare('==', 40, 40)).toBe(false);
  });
});
