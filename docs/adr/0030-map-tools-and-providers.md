# ADR 0030: Map tools and providers

**Status:** accepted (S24, 2026-12-02)

## Context

SPEC §13 lists street, satellite and terrain maps, 3D, altitude, clustering, device icons and colours, measurement, polygon/circle/rectangle drawing, markers, waypoints, KML/GeoJSON import, overlays, configurable layers, automatic fitting, alternative providers and fallbacks, without mandatory paid subscriptions.

## Decisions

- **Keep MapLibre and the existing `MapView` props.** Six pages use the component, and all keep working unchanged. Our sources and layers are reinstalled on every `style.load`, so switching basemaps (and clustering, which is fixed per source) never loses data.
- **Providers from configuration** (`packages/shared/src/mapproviders.ts`): OpenFreeMap styles by default; satellite and terrain only when an operator sets an https tile template. Unconfigured layers are visibly unavailable. The dev stack enables the keyless AWS Open Data terrain tiles so 3D can be demonstrated; production decides explicitly.
- **Fallback basemap**: on a style or tile failure the map switches once to an offline grid style, so the COP keeps working without the tile provider.
- **Icons with SDF shape images** (circle, triangle, square, diamond, star) coloured per device, group or status. **Altitude** appears in labels and as fill-extrusion columns in 3D (no 3D model dependency).
- **Tools without new dependencies** (no Terra Draw or Turf): drawing and measuring are small state machines writing to a `draft` source; geodesy is in `packages/shared/src/geo.ts` (haversine, spherical area, destination and circle polygons), unit-tested against known values. Rejected: Terra Draw (another moving part for five tools) and Turf (large for the few functions needed).
- **Imports**: parsed in the browser (GeoJSON, KML: DOCTYPE/entities refused, 2 MiB cap), then validated by the API (zod shape, ≤ 5000 vertices per feature, ≤ 200 per import, ≤ 300 features per event, PostGIS `ST_IsValid`; all or nothing). Overlays, markers and routes live in a `map_features` table in the event DB (display only, never alerts). Polygons can be imported as geofences.
- **Geofences** can be renamed and disabled (disabled ones never alert). Circles are stored as 64-sided polygons, so all geofence logic stays polygon-based.

## Consequences

Tests: `unit/geo.test.ts` (8), `integration/mapfeatures.test.ts` (5, including adversarial imports), Playwright map-tools flow with screenshots (2D dark basemap, 3D terrain and altitude). Satellite imagery remains ⛔ until the owner chooses a provider and key.
