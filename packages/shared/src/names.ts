export const LABEL_MANAGED = 'io.conspectus.managed';
export const LABEL_EVENT = 'io.conspectus.event';
export const LABEL_COMPONENT = 'io.conspectus.component';

export interface EventResourceNames { prefix: string; network: string; volume: string; db: string; worker: string }

/** Deterministic Docker names, derived only from the server-generated short id. */
export function eventResourceNames(shortId: string): EventResourceNames {
  if (!/^[a-z0-9]{10}$/.test(shortId)) throw new Error('invalid event short id');
  const prefix = `cx-ev-${shortId}`;
  return { prefix, network: `${prefix}-net`, volume: `${prefix}-data`, db: `${prefix}-db`, worker: `${prefix}-worker` };
}

export function eventLabels(eventId: string, component: string): Record<string, string> {
  if (!/^[0-9a-f-]{36}$/.test(eventId)) throw new Error('invalid event id');
  return { [LABEL_MANAGED]: 'true', [LABEL_EVENT]: eventId, [LABEL_COMPONENT]: component };
}

/** Redis pub/sub channel the API uses to wake the orchestrator immediately. */
export const WAKE_CHANNEL = 'conspectus:orchestrator:wake';
