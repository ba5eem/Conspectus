export const EVENT_STATES = [
  'draft', 'scheduled', 'provisioning', 'preflight', 'active', 'post_event', 'destroying', 'destroyed', 'failed',
] as const;
export type EventState = (typeof EVENT_STATES)[number];

/** States in which the event stack exists and accepts telemetry. */
export const LIVE_STATES: readonly EventState[] = ['preflight', 'active', 'post_event'];
/** States that hold (or will hold) capacity. */
export const CAPACITY_STATES: readonly EventState[] = ['scheduled', 'provisioning', 'preflight', 'active', 'post_event', 'destroying'];

export const MAX_PREFLIGHT_SECONDS = 7 * 24 * 3600;
export const DEFAULT_POST_EVENT_SECONDS = 48 * 3600;
export const MAX_EVENT_DURATION_SECONDS = 31 * 24 * 3600;

export interface Windows { provisionAt: Date; expiresAt: Date }

export function computeWindows(startsAt: Date, endsAt: Date, preflightSeconds: number, postEventSeconds: number): Windows {
  return {
    provisionAt: new Date(startsAt.getTime() - preflightSeconds * 1000),
    expiresAt: new Date(endsAt.getTime() + postEventSeconds * 1000),
  };
}

/** Half-open interval overlap. */
export function overlaps(aStart: Date, aEnd: Date, bStart: Date, bEnd: Date): boolean {
  return aStart.getTime() < bEnd.getTime() && bStart.getTime() < aEnd.getTime();
}

/**
 * Peak occupancy (#65): the largest number of windows that hold capacity at the same instant within
 * [from, to). Windows are half-open, so one ending exactly when another starts doesn't overlap it, and
 * each window is clipped to [from, to). This is the quantity admission must compare with the limit; the
 * number of windows that merely intersect [from, to) overstates it when they are disjoint from each other.
 */
export function peakOccupancy(windows: readonly { provisionAt: Date; expiresAt: Date }[], from: Date, to: Date): number {
  const f = from.getTime(), t = to.getTime();
  const edges: [number, number][] = [];
  for (const w of windows) {
    const a = Math.max(w.provisionAt.getTime(), f), b = Math.min(w.expiresAt.getTime(), t);
    if (a < b) { edges.push([a, 1]); edges.push([b, -1]); }
  }
  edges.sort((x, y) => x[0] - y[0] || x[1] - y[1]); // at equal times, ends (-1) before starts (+1)
  let cur = 0, peak = 0;
  for (const [, d] of edges) { cur += d; if (cur > peak) peak = cur; }
  return peak;
}

/** Which live phase a provisioned event is in at `now`. */
export function phaseAt(now: Date, startsAt: Date, endsAt: Date, expiresAt: Date): EventState {
  if (now >= expiresAt) return 'destroying';
  if (now >= endsAt) return 'post_event';
  if (now >= startsAt) return 'active';
  return 'preflight';
}
