import { describe, expect, it } from 'vitest';
import { API } from '../helpers.ts';

/**
 * The SPA is served by the API. Without a browser in the default profile, we verify that the
 * built bundle is served, contains the branded landing page and the MapLibre/OpenFreeMap map,
 * and that client-side routes fall back to index.html.
 */
describe('web app (landing page + map bundle)', () => {
  it('serves the branded landing page shell and assets', async () => {
    const html = await (await fetch(`${API}/`)).text();
    expect(html).toContain('<title>Conspectus: on-demand IoT monitoring and research infrastructure</title>');
    expect(html).toContain('og:title');
    expect(html).toContain('favicon.svg');
    const scripts = [...html.matchAll(/src="(\/assets\/[^"]+\.js)"/g)].map((m) => m[1]);
    const styles = [...html.matchAll(/href="(\/assets\/[^"]+\.css)"/g)].map((m) => m[1]);
    expect(scripts.length).toBeGreaterThan(0);
    const js = (await Promise.all(scripts.map(async (s) => (await fetch(`${API}${s}`)).text()))).join('\n');
    expect(js).toContain('Observe. Analyze. Discover.');
    expect(js).toContain('Your entire field operation. One unified view.');
    expect(js).toContain('https://tiles.openfreemap.org/styles/liberty');
    expect(js).toContain('maplibre');
    expect(js).toContain('device-detail');
    const css = (await Promise.all(styles.map(async (s) => (await fetch(`${API}${s}`)).text()))).join('\n');
    expect(css).toContain('maplibregl');
  });

  it('falls back to index.html for client routes, but not for unknown API routes', async () => {
    const r = await fetch(`${API}/app/events/00000000-0000-0000-0000-000000000000`);
    expect(r.status).toBe(200);
    expect(await r.text()).toContain('<div id="root">');
    const api = await fetch(`${API}/api/nope`);
    expect(api.status).toBe(404);
    expect(await api.json()).toEqual({ error: 'not_found' });
  });
});
