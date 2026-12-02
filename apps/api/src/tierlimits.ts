import { minIntervalFor, tierOf } from '#shared/tiers.ts';
import { HttpError } from './context.ts';
import { getPricingUrl } from './ingest-core.ts';

/** Refuses a configured reporting interval below the event tier's minimum (S27 follow-up, ADR 0034). */
export function assertReportingInterval(tierId: string | null | undefined, seconds: number | null | undefined, what = 'expected reporting interval'): void {
  if (seconds === null || seconds === undefined) return;
  const min = minIntervalFor(tierId);
  if (seconds >= min) return;
  const tier = tierOf(tierId);
  throw new HttpError(400, 'tier_limit', `the ${tier.label.toLowerCase()} allows one reading per device every ${min} s at most; set the ${what} to ${min} s or more. Faster reporting: ${getPricingUrl()}`,
    { limit: 'reporting_interval', minIntervalSeconds: min, tier: tier.id, pricingUrl: getPricingUrl() });
}
