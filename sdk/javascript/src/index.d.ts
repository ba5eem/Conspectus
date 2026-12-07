export class ConspectusError extends Error { status: number | null; body: unknown; constructor(message: string, status?: number | null, body?: unknown) }
export class ConspectusAuthError extends ConspectusError {}
export class ConspectusBufferError extends ConspectusError { cause?: unknown }
export function endpoint(baseUrl: string, name: 'telemetry' | 'ping' | 'enroll' | 'openapi.json'): string;
export function ping(baseUrl: string, token: string): Promise<{ ok: true; device_id: string; event: string; event_state: string; server_time: string }>;
export function enroll(baseUrl: string, enrollmentToken: string, deviceId: string, extra?: Record<string, unknown>): Promise<{ device_id: string; token: string; ingest_url: string; websocket_url: string }>;
export interface Buffer { load(): Promise<{ outbox: any[]; dead: any[] }>; save(state: { outbox: any[]; dead: any[] }): Promise<void> }
export class MemoryBuffer implements Buffer { state: { outbox: any[]; dead: any[] }; load(): Promise<any>; save(s: any): Promise<void> }
export class FileBuffer implements Buffer { constructor(path: string); load(): Promise<any>; save(s: any): Promise<void> }
export class LocalStorageBuffer implements Buffer { constructor(key?: string); load(): Promise<any>; save(s: any): Promise<void> }
export interface FlushResult { accepted: number; duplicates: number; rejected: number; remaining: number; requests: number; errors: string[] }
export interface ClientOptions {
  baseUrl: string; token: string; deviceId?: string; bufferFile?: string; buffer?: Buffer;
  transport?: 'http' | 'ws' | 'mqtt'; transportOptions?: { url?: string; eventSlug?: string; deviceId?: string; ca?: string | Uint8Array; WebSocketImpl?: unknown };
  maxBatch?: number; maxBuffered?: number; timeoutMs?: number; backoffInitialMs?: number; backoffMaxMs?: number; sleepFn?: (ms: number) => Promise<void>;
  onBufferError?: (err: ConspectusBufferError, messageId: string) => void;
}
export class ConspectusClient {
  constructor(o: ClientOptions);
  stats: { recorded: number; accepted: number; duplicates: number; rejected: number; dropped: number; retries: number; bufferErrors: number };
  /** Fire-and-forget: returns the message_id at once; a failed save is reported via onBufferError/lastBufferError. */
  record(values: Record<string, unknown>, o?: { timestamp?: string | Date; messageId?: string }): string;
  /** Resolves with the message_id once saved in the buffer; rejects with ConspectusBufferError otherwise. */
  recordDurable(values: Record<string, unknown>, o?: { timestamp?: string | Date; messageId?: string }): Promise<string>;
  lastBufferError: ConspectusBufferError | null;
  buffered(): Promise<number>;
  deadLetters(): Promise<{ message: any; errors: string[]; at: string }[]>;
  flush(o?: { maxAttempts?: number }): Promise<FlushResult>;
  start(intervalMs?: number): void;
  stop(o?: { flush?: boolean }): Promise<void>;
  close(): Promise<void>;
}
