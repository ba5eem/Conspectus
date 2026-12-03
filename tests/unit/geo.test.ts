import { describe, expect, it } from 'vitest';
import { areaM2, circleRing, distanceM, formatArea, formatDistance, parseGeoJson, parseImport, parseKml, pathLengthM, rectangleRing } from '#shared/geo.ts';
import { mapProvidersFromEnv } from '#shared/mapproviders.ts';

describe('map geometry helpers (S24)', () => {
  it('distance: 1° of latitude ≈ 111.2 km; a 3-4-5 path adds up', () => {
    expect(distanceM([0, 0], [0, 1]) / 1000).toBeCloseTo(111.195, 2);
    expect(pathLengthM([[0, 0], [0, 1], [0, 2]]) / 1000).toBeCloseTo(222.39, 1);
  });
  it('area: a 1 km × 1 km square at the equator is ~1 km²; circles approximate πr²', () => {
    const d = 1000 / 111_195;
    expect(areaM2([[0, 0], [d, 0], [d, d], [0, d], [0, 0]]) / 1e6).toBeCloseTo(1, 2);
    const c = circleRing([123.97, 10.31], 500);
    expect(c).toHaveLength(65);
    expect(c[0]).toEqual(c[64]);
    expect(areaM2(c) / (Math.PI * 500 ** 2)).toBeCloseTo(1, 2); // 64-gon within 0.2 %
    expect(distanceM([123.97, 10.31], c[16])).toBeCloseTo(500, 0);
    expect(rectangleRing([2, 2], [1, 1])).toEqual([[1, 1], [2, 1], [2, 2], [1, 2], [1, 1]]);
  });
  it('formats distances and areas', () => {
    expect(formatDistance(8.25)).toBe('8.3 m');
    expect(formatDistance(1234)).toBe('1.23 km');
    expect(formatArea(950)).toBe('950 m²');
    expect(formatArea(25_000)).toBe('2.50 ha');
    expect(formatArea(3_200_000)).toBe('3.20 km²');
  });
});

describe('imports (S24)', () => {
  it('GeoJSON: FeatureCollection, Feature, geometry, GeometryCollection; unsupported types are warned about', () => {
    const fc = parseGeoJson(JSON.stringify({ type: 'FeatureCollection', features: [
      { type: 'Feature', properties: { name: 'Camp' }, geometry: { type: 'Point', coordinates: [1, 2] } },
      { type: 'Feature', properties: {}, geometry: { type: 'GeometryCollection', geometries: [{ type: 'LineString', coordinates: [[0, 0], [1, 1]] }] } },
      { type: 'Feature', properties: { name: 'bad' }, geometry: { type: 'Circle', coordinates: [0, 0] } },
    ] }));
    expect(fc.features.map((f) => [f.properties.name, f.geometry.type])).toEqual([['Camp', 'Point'], ['Feature 2 1', 'LineString']]);
    expect(fc.warnings).toHaveLength(1);
    expect(parseGeoJson('{"type":"Point","coordinates":[3,4]}').features).toHaveLength(1);
    expect(() => parseGeoJson('not json')).toThrow('not valid JSON');
    expect(() => parseGeoJson('{"hello":1}')).toThrow('not GeoJSON');
  });
  it('KML: placemarks with points, lines, polygons with holes, and multi-geometry', () => {
    const kml = `<?xml version="1.0"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document>
      <Placemark><name><![CDATA[Base <A>]]></name><Point><coordinates>123.97,10.31,0</coordinates></Point></Placemark>
      <Placemark><name>Transect</name><LineString><coordinates>1,1 2,2 3,3</coordinates></LineString></Placemark>
      <Placemark><name>Zone</name><Polygon><outerBoundaryIs><LinearRing><coordinates>0,0 4,0 4,4 0,4 0,0</coordinates></LinearRing></outerBoundaryIs>
        <innerBoundaryIs><LinearRing><coordinates>1,1 2,1 2,2 1,2 1,1</coordinates></LinearRing></innerBoundaryIs></Polygon></Placemark>
      <Placemark><name>Pair</name><MultiGeometry><Point><coordinates>5,5</coordinates></Point><Point><coordinates>6,6</coordinates></Point></MultiGeometry></Placemark>
    </Document></kml>`;
    const r = parseKml(kml);
    expect(r.features.map((f) => f.properties.name)).toEqual(['Base &lt;A>', 'Transect', 'Zone', 'Pair 1', 'Pair 2']);
    expect(r.features[2].geometry.coordinates).toHaveLength(2); // outer + hole
    expect(parseImport('x.kml', kml).features).toHaveLength(5);
  });
  it('rejects hostile or broken KML: entities, missing root, bad coordinates, oversized files', () => {
    expect(() => parseKml('<?xml version="1.0"?><!DOCTYPE kml [<!ENTITY x SYSTEM "file:///etc/passwd">]><kml>&x;</kml>')).toThrow(/DOCTYPE/);
    expect(() => parseKml('<gpx></gpx>')).toThrow(/not KML/);
    expect(() => parseKml('<kml><Placemark><Point><coordinates>abc,def</coordinates></Point></Placemark></kml>')).toThrow(/bad coordinate/);
    expect(() => parseGeoJson(' '.repeat(2 * 1024 * 1024 + 1))).toThrow(/larger than/);
  });
});

describe('map providers (S24)', () => {
  it('streets by default; satellite and terrain only with valid https tile templates', () => {
    const none = mapProvidersFromEnv({});
    expect(none.styles.map((s) => s.id)).toEqual(['streets', 'light', 'dark']);
    expect(none.satellite.available).toBe(false);
    expect(none.terrain.available).toBe(false);
    const ok = mapProvidersFromEnv({ MAP_SATELLITE_TILES: 'https://tiles.example/{z}/{x}/{y}.jpg', MAP_TERRAIN_TILES: 'https://dem.example/{z}/{x}/{y}.png', MAP_TERRAIN_ENCODING: 'mapbox' });
    expect(ok.satellite).toMatchObject({ available: true, tiles: 'https://tiles.example/{z}/{x}/{y}.jpg' });
    expect(ok.terrain).toMatchObject({ available: true, encoding: 'mapbox' });
    expect(mapProvidersFromEnv({ MAP_SATELLITE_TILES: 'http://insecure/{z}/{x}/{y}' }).satellite.available).toBe(false);
  });
});
