import type { Sql } from 'postgres';
import type { Redis } from 'ioredis';
import type { Transporter } from 'nodemailer';
import type { z } from 'zod';
import type { Config } from '#shared/config.ts';
import type { EventDbs } from './eventdb.ts';

export interface Ctx {
  cfg: Config;
  sql: Sql;
  redis: Redis;
  mailer: Transporter;
  eventDbs: EventDbs;
}

export class HttpError extends Error {
  status: number;
  code: string;
  extra: Record<string, unknown>;
  constructor(status: number, code: string, message?: string, extra: Record<string, unknown> = {}) {
    super(message ?? code);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function parseBody<S extends z.ZodType>(schema: S, body: unknown): z.output<S> {
  const r = schema.safeParse(body);
  if (!r.success) {
    throw new HttpError(400, 'validation_failed', 'request body is invalid', {
      issues: r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  return r.data;
}

/** Fixed-window rate limiter. Returns false when the limit is exceeded. */
export async function rateLimit(redis: Redis, key: string, max: number, windowSec: number): Promise<boolean> {
  const n = await redis.incr(key);
  if (n === 1) await redis.expire(key, windowSec);
  return n <= max;
}
