import type { Ctx } from './context.ts';
import { DEFAULT_PLATFORM_SETTINGS, type PlatformSettings } from '#shared/platform.ts';

/** Platform settings (ADR 0019), cached briefly so hot paths (every request in maintenance) stay cheap. */
let cache: { at: number; value: PlatformSettings } | null = null;

export async function getPlatformSettings(ctx: Ctx): Promise<PlatformSettings> {
  if (cache && Date.now() - cache.at < 2000) return cache.value;
  const rows = await ctx.sql`SELECT key, value FROM platform_settings`;
  const value: any = structuredClone(DEFAULT_PLATFORM_SETTINGS);
  for (const r of rows) if (r.key in value) value[r.key] = r.value;
  cache = { at: Date.now(), value };
  return value;
}

export async function setPlatformSettings(ctx: Ctx, patch: Partial<PlatformSettings>, actor: string): Promise<PlatformSettings> {
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    // Wrapped, so that null ("use the configured default") is stored as JSON null rather than SQL NULL,
    // and scalars stay JSON scalars (a bare string parameter would be stored as a JSON string).
    await ctx.sql`INSERT INTO platform_settings (key, value, updated_by) VALUES (${key}, (${ctx.sql.json({ v: value } as any)}::jsonb -> 'v'), ${actor})
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`;
  }
  cache = null;
  return getPlatformSettings(ctx);
}

/** App Store review access is on only when configured (production secrets) and switched on by an administrator. */
export async function activeAppReview(ctx: Ctx): Promise<{ email: string; code: string } | null> {
  if (!ctx.cfg.appReview) return null;
  return (await getPlatformSettings(ctx)).appReview ? ctx.cfg.appReview : null;
}

export const effectiveMaxConcurrent = (ctx: Ctx, s: PlatformSettings) => s.maxConcurrentEvents ?? ctx.cfg.maxConcurrentEvents;

/** Per-minute ingestion counters in Redis for the admin dashboard (no payloads, just counts). */
export function countIngest(ctx: Ctx, accepted: number, rejected: number): void {
  const minute = Math.floor(Date.now() / 60_000);
  const m = ctx.redis.multi();
  if (accepted) m.incrby(`stats:ingest:acc:${minute}`, accepted).expire(`stats:ingest:acc:${minute}`, 7200);
  if (rejected) m.incrby(`stats:ingest:rej:${minute}`, rejected).expire(`stats:ingest:rej:${minute}`, 7200);
  if (accepted || rejected) m.exec().catch(() => {});
}
