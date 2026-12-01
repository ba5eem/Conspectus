import { describe, expect, it } from 'vitest';
import { API } from '../helpers.ts';

/** Installable app (ADR 0024): manifest, icons, service worker, offline page and their headers. */
describe('installable app (PWA)', () => {
  it('serves a valid web app manifest', async () => {
    const r = await fetch(`${API}/manifest.webmanifest`);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toMatch(/application\/manifest\+json/);
    expect(r.headers.get('cache-control')).toBe('no-cache');
    const m: any = await r.json();
    expect(m).toMatchObject({ name: 'Conspectus', start_url: '/app', scope: '/', display: 'standalone' });
    const sizes = m.icons.map((i: any) => `${i.sizes}:${i.purpose}`);
    expect(sizes).toEqual(expect.arrayContaining(['192x192:any', '512x512:any', '512x512:maskable']));
    for (const i of m.icons) {
      const img = await fetch(`${API}${i.src}`);
      expect(img.status, i.src).toBe(200);
      expect(img.headers.get('content-type')).toBe('image/png');
      const b = Buffer.from(await img.arrayBuffer());
      expect(b.subarray(1, 4).toString()).toBe('PNG');
      expect(b.readUInt32BE(16)).toBe(Number(i.sizes.split('x')[0])); // PNG width matches
    }
  });

  it('serves the service worker uncached at the root scope, and it never caches the API', async () => {
    const r = await fetch(`${API}/sw.js`);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toMatch(/javascript/);
    expect(r.headers.get('cache-control')).toBe('no-cache');
    expect(r.headers.get('service-worker-allowed')).toBe('/');
    const src = await r.text();
    expect(src).toContain("url.pathname.startsWith('/api/')) return");
    expect((await fetch(`${API}/offline.html`)).status).toBe(200);
  });

  it('the app shell links the manifest and theme colour', async () => {
    const html = await (await fetch(`${API}/app`)).text();
    expect(html).toContain('rel="manifest" href="/manifest.webmanifest"');
    expect(html).toContain('name="theme-color"');
    expect(html).toContain('apple-touch-icon');
  });
});
