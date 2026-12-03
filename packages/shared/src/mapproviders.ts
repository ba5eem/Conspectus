/**
 * Map providers (S24, SPEC §13). Street styles default to OpenFreeMap (free, no key, attribution in the
 * style). Satellite imagery and terrain need a provider chosen by the operator; until configured the
 * UI shows them as unavailable. No provider is assumed to guarantee availability: the map falls back to
 * a plain grid when tiles fail. See docs/map-providers.md.
 */
export interface MapProviders {
  styles: { id: string; label: string; url: string; dark?: boolean }[];
  satellite: { available: boolean; tiles?: string; attribution?: string; maxzoom?: number; reason?: string };
  terrain: { available: boolean; tiles?: string; encoding?: 'terrarium' | 'mapbox'; attribution?: string; maxzoom?: number; reason?: string };
}

const OFM = 'https://tiles.openfreemap.org/styles';

export function mapProvidersFromEnv(env: Record<string, string | undefined> = process.env): MapProviders {
  const httpsTemplate = (v?: string) => (v && /^https:\/\/[^\s]+\{z\}[^\s]*\{x\}[^\s]*\{y\}/.test(v) ? v : undefined);
  const sat = httpsTemplate(env.MAP_SATELLITE_TILES);
  const dem = httpsTemplate(env.MAP_TERRAIN_TILES);
  return {
    styles: [
      { id: 'streets', label: 'Streets', url: env.MAP_STYLE_STREETS || `${OFM}/liberty` },
      { id: 'light', label: 'Light', url: env.MAP_STYLE_LIGHT || `${OFM}/positron` },
      { id: 'dark', label: 'Dark', url: env.MAP_STYLE_DARK || `${OFM}/dark`, dark: true },
    ],
    satellite: sat
      ? { available: true, tiles: sat, attribution: env.MAP_SATELLITE_ATTRIBUTION || 'Satellite imagery provider (set MAP_SATELLITE_ATTRIBUTION)', maxzoom: Number(env.MAP_SATELLITE_MAXZOOM || 19) }
      : { available: false, reason: 'No satellite imagery provider configured (MAP_SATELLITE_TILES).' },
    terrain: dem
      ? { available: true, tiles: dem, encoding: env.MAP_TERRAIN_ENCODING === 'mapbox' ? 'mapbox' : 'terrarium', attribution: env.MAP_TERRAIN_ATTRIBUTION || 'Elevation data provider (set MAP_TERRAIN_ATTRIBUTION)', maxzoom: Number(env.MAP_TERRAIN_MAXZOOM || 15) }
      : { available: false, reason: 'No elevation provider configured (MAP_TERRAIN_TILES).' },
  };
}
