import { useEffect, useState } from 'react';
import type { MapProviders } from '#shared/mapproviders.ts';
import { api } from './api';

/** Map provider configuration from /api/platform (S24), fetched once per page load. */
let cached: Promise<MapProviders | null> | null = null;
export function useMapProviders(): MapProviders | null {
  const [p, setP] = useState<MapProviders | null>(null);
  useEffect(() => {
    cached ??= api.get('/api/platform').then((r) => r.map ?? null, () => null);
    cached.then(setP);
  }, []);
  return p;
}
