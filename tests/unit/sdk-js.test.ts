import { describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConspectusBufferError, ConspectusClient, FileBuffer, MemoryBuffer } from '../../sdk/javascript/src/index.js';

/** A buffer whose saves can be made to fail. */
class FlakyBuffer extends MemoryBuffer {
  declare state: any;
  failSaves = 0;
  saved: string[][] = [];
  async save(state: any) {
    if (this.failSaves > 0) { this.failSaves--; throw new Error('ENOSPC: no space left on device'); }
    this.saved.push(state.outbox.map((m: any) => m.message_id));
    // persist a deep copy, as a real store would
    this.state = JSON.parse(JSON.stringify(state));
  }
  async load() { return JSON.parse(JSON.stringify(this.state)); }
}

const acceptAll = { send: async (batch: any[]) => batch.map((m) => ({ message_id: m.message_id, status: 'accepted' })), close: async () => {} };
const mk = (o: Record<string, unknown> = {}) => {
  const c = new ConspectusClient({ baseUrl: 'http://offline.invalid', token: 't', deviceId: 'd1', sleepFn: async () => {}, ...o });
  return c;
};

describe('JavaScript SDK durability (#58)', () => {
  it('recordDurable rejects when the save fails, and the reading is not buffered in memory or on reopen', async () => {
    const buf = new FlakyBuffer();
    const c = mk({ buffer: buf });
    buf.failSaves = 1;
    await expect(c.recordDurable({ temp: 1 })).rejects.toBeInstanceOf(ConspectusBufferError);
    expect(await c.buffered()).toBe(0);
    expect(c.stats.recorded).toBe(0);
    const reopened = mk({ buffer: buf });
    expect(await reopened.buffered()).toBe(0);
  });

  it('a successful retry after a failed save buffers the reading once and it survives reopen', async () => {
    const buf = new FlakyBuffer();
    const c = mk({ buffer: buf });
    buf.failSaves = 1;
    await expect(c.recordDurable({ temp: 1 }, { messageId: 'm1' })).rejects.toThrow(/not buffered/);
    await expect(c.recordDurable({ temp: 1 }, { messageId: 'm1' })).resolves.toBe('m1');
    expect(await c.buffered()).toBe(1);
    expect(await mk({ buffer: buf }).buffered()).toBe(1);
  });

  it('record() reports a failed save (callback, lastBufferError, stats) and keeps memory consistent with storage', async () => {
    const buf = new FlakyBuffer();
    const seen: string[] = [];
    const c = mk({ buffer: buf, onBufferError: (_e: unknown, id: string) => seen.push(id) });
    await c.recordDurable({ temp: 0 });
    buf.failSaves = 1;
    const id = c.record({ temp: 1 });
    expect(await c.buffered()).toBe(1); // waits for the queued write; the failed one was rolled back
    expect(seen).toEqual([id]);
    expect(c.lastBufferError).toBeInstanceOf(ConspectusBufferError);
    expect(c.stats.bufferErrors).toBe(1);
    expect(await mk({ buffer: buf }).buffered()).toBe(1);
  });

  it('a rolled-back save does not drop older readings when the buffer is full', async () => {
    const buf = new FlakyBuffer();
    const c = mk({ buffer: buf, maxBuffered: 2 });
    await c.recordDurable({ v: 1 }, { messageId: 'a' });
    await c.recordDurable({ v: 2 }, { messageId: 'b' });
    buf.failSaves = 1;
    await expect(c.recordDurable({ v: 3 }, { messageId: 'c' })).rejects.toBeInstanceOf(ConspectusBufferError);
    expect(c.stats.dropped).toBe(0);
    (c as any).transport = acceptAll as any;
    const r = await c.flush();
    expect(r.accepted).toBe(2);
  });

  it('FileBuffer: a missing file is empty, an unreadable or corrupt file is an error (not silently empty)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sdkjs-'));
    expect(await new FileBuffer(join(dir, 'none.json')).load()).toEqual({ outbox: [], dead: [] });
    writeFileSync(join(dir, 'bad.json'), '{"outbox": [');
    await expect(new FileBuffer(join(dir, 'bad.json')).load()).rejects.toBeInstanceOf(ConspectusBufferError);
    writeFileSync(join(dir, 'shape.json'), '{"outbox": 5}');
    await expect(new FileBuffer(join(dir, 'shape.json')).load()).rejects.toThrow(/corrupt/);
    mkdirSync(join(dir, 'adir.json'));
    await expect(new FileBuffer(join(dir, 'adir.json')).load()).rejects.toThrow(/cannot read/);
    // the client refuses to record over a corrupt file instead of overwriting it
    const c = mk({ bufferFile: join(dir, 'bad.json') });
    await expect(c.recordDurable({ temp: 1 })).rejects.toBeInstanceOf(ConspectusBufferError);
  });

  it('FileBuffer: interrupted persistence (write fails) rejects and reopen sees the last good state', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sdkjs-'));
    const path = join(dir, 'buf.json');
    const c = mk({ bufferFile: path });
    await c.recordDurable({ temp: 1 }, { messageId: 'ok' });
    mkdirSync(`${path}.tmp`); // the temp file cannot be written
    await expect(c.recordDurable({ temp: 2 }, { messageId: 'lost' })).rejects.toBeInstanceOf(ConspectusBufferError);
    expect(await c.buffered()).toBe(1);
    const again = mk({ bufferFile: path });
    expect(await again.buffered()).toBe(1);
  });
});

describe('JavaScript SDK background loop (#64)', () => {
  it('stop() while a request is held: zero further sends after it is released', async () => {
    let calls = 0;
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    const c = mk();
    (c as any).transport = { send: async (batch: any[]) => { calls++; await held; return batch.map((m) => ({ message_id: m.message_id, status: 'accepted' })); }, close: async () => {} } as any;
    await c.recordDurable({ temp: 1 });
    c.start(5);
    await new Promise((r) => setTimeout(r, 20));
    expect(calls).toBe(1);
    await c.stop({ flush: false });
    release();
    await new Promise((r) => setTimeout(r, 100));
    await c.recordDurable({ temp: 2 });
    await new Promise((r) => setTimeout(r, 50));
    expect(calls).toBe(1);
  });

  it('close() waits for the in-flight flush, then closes the transport; nothing runs afterwards', async () => {
    let calls = 0; let closed = false; let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    const c = mk();
    (c as any).transport = { send: async (batch: any[]) => { calls++; await held; return batch.map((m) => ({ message_id: m.message_id, status: 'accepted' })); }, close: async () => { closed = true; } } as any;
    await c.recordDurable({ temp: 1 });
    c.start(5);
    await new Promise((r) => setTimeout(r, 20));
    const closing = c.close();
    await new Promise((r) => setTimeout(r, 20));
    expect(closed).toBe(false);
    release();
    await closing;
    expect(closed).toBe(true);
    await c.recordDurable({ temp: 2 });
    await new Promise((r) => setTimeout(r, 50));
    expect(calls).toBe(1);
  });

  it('an intentional restart runs exactly one loop', async () => {
    const flushes: number[] = [];
    const c = mk();
    const orig = c.flush.bind(c);
    (c as any).flush = (o: any) => { flushes.push(Date.now()); return orig(o); };
    (c as any).transport = acceptAll as any;
    c.start(20);
    await new Promise((r) => setTimeout(r, 10));
    await c.stop({ flush: false });
    c.start(20);
    c.start(20); // second start is a no-op
    await new Promise((r) => setTimeout(r, 110));
    await c.stop({ flush: false });
    const n = flushes.length;
    // one loop at 20 ms over ~110 ms: about 6 ticks (+1 from the first start); two loops would be ~12
    expect(n).toBeGreaterThanOrEqual(3);
    expect(n).toBeLessThanOrEqual(8);
    await new Promise((r) => setTimeout(r, 60));
    expect(flushes.length).toBe(n);
  });
});
