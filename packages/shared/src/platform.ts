import { createHmac } from 'node:crypto';
import { z } from 'zod';

/** Platform operator settings (ADR 0019). Stored as key/value rows; defaults apply when unset. */
export const platformSettingsSchema = z.object({
  registrationsPaused: z.boolean(),
  eventCreationPaused: z.boolean(),
  maintenance: z.object({ enabled: z.boolean(), message: z.string().max(300) }),
  /** null = use MAX_CONCURRENT_EVENTS from configuration. */
  maxConcurrentEvents: z.number().int().min(0).max(100).nullable(),
  /** Max events per owner that are not destroyed (0 = unlimited). */
  eventsPerOwner: z.number().int().min(0).max(1000),
  /** Operator notice on the public status page (ADR 0020). */
  statusNotice: z.object({ level: z.enum(['info', 'degraded', 'outage']), message: z.string().trim().min(1).max(500) }).nullable(),
  /** Public demo (ADR 0021): which scenarios run (each is one small event stack; at most 4). */
  demo: z.object({ enabled: z.boolean(), scenarios: z.array(z.enum(['drones', 'environment', 'robots', 'search-rescue'])).max(4) }),
  /** App Store review access (I4): the review address's fixed code and the private review event. Needs APP_REVIEW_EMAIL and APP_REVIEW_CODE. */
  appReview: z.boolean(),
});
export type PlatformSettings = z.output<typeof platformSettingsSchema>;
export const DEFAULT_PLATFORM_SETTINGS: PlatformSettings = {
  registrationsPaused: false, eventCreationPaused: false,
  maintenance: { enabled: false, message: '' },
  maxConcurrentEvents: null, eventsPerOwner: 0, statusNotice: null,
  demo: { enabled: false, scenarios: ['drones'] },
  appReview: false,
};

/** Shared secret for the orchestrator's read-only stats endpoint, derived from the master key. */
export const statsToken = (masterKey: Buffer) => createHmac('sha256', masterKey).update('conspectus:orchestrator-stats:v1').digest('hex');

export const isPlatformAdmin = (email: string) =>
  (process.env.PLATFORM_ADMIN_EMAILS ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean).includes(email.toLowerCase());
