# Map providers

Conspectus uses MapLibre GL JS. Which basemaps are offered is configured by environment variables on the API (`/api/platform` publishes the result to the browser). Every layer that needs a provider is shown as **unavailable** in the map toolbar until it's configured. No paid subscription is needed for the core product.

| Layer | Default | Configure | Notes |
|---|---|---|---|
| Streets, Light, Dark | OpenFreeMap (`liberty`, `positron`, `dark`) | `MAP_STYLE_STREETS`, `MAP_STYLE_LIGHT`, `MAP_STYLE_DARK` (any MapLibre style URL) | Free and keyless; attribution is in the style. OpenFreeMap makes no availability guarantee for commercial use, so operators may self-host tiles or switch providers. |
| Satellite | not configured | `MAP_SATELLITE_TILES` (https XYZ raster template with `{z}/{x}/{y}`), `MAP_SATELLITE_ATTRIBUTION`, `MAP_SATELLITE_MAXZOOM` | Most imagery providers need an account and key (for example MapTiler, Esri, Mapbox) and have their own terms; put the key in the template URL and respect the provider's attribution and usage limits. |
| Terrain / 3D | dev: AWS Open Data Terrain Tiles (terrarium) | `MAP_TERRAIN_TILES` (raster-DEM template), `MAP_TERRAIN_ENCODING` (`terrarium` or `mapbox`), `MAP_TERRAIN_ATTRIBUTION`, `MAP_TERRAIN_MAXZOOM` | Set `MAP_TERRAIN_TILES=` (empty) to disable. The AWS dataset needs attribution to its sources; check its current terms before production use. |

Only `https://` tile templates are accepted, so mixed content and plain-HTTP tile servers are refused.

## Fallbacks

- If the basemap style or its tiles can't be loaded, the map switches to a plain grid. Devices, geofences, trails and overlays keep working, and the toolbar says the basemap is unavailable.
- Terrain and satellite controls are disabled (with the reason as a tooltip) when not configured.

## Map tools (Map tab toolbar)

Basemap switcher, terrain, altitude columns (3D, from the schema's altitude mapping), clustering, layer visibility, fit to devices, distance and area measurement (haversine and spherical area on a 6 371 km sphere), polygon/circle/rectangle geofences (circles are stored as 64-sided polygons), markers, waypoint routes, and GeoJSON/KML import as overlays or as geofences. Imports are parsed in the browser (KML without DOCTYPE or entities; at most 2 MiB) and validated again by the API (vertex and feature limits, PostGIS `ST_IsValid`). Per-device icon and colour are set with `PATCH /api/events/:id/devices/:deviceId`.
