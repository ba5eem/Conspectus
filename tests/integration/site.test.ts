import { describe, expect, it } from 'vitest';
import { API } from '../helpers.ts';
import { SITE_PAGES, withPageMeta } from '#shared/site.ts';

/**
 * Public website pages (S32): each route serves the app with its own title, description and canonical URL
 * (so crawlers and link previews see them without JavaScript), and appears in the sitemap and robots.txt.
 */
const NEW_PAGES = ['/about', '/engineering', '/technology', '/benchmarks', '/security', '/privacy', '/terms', '/docs', '/use-cases', '/hire', '/contact'];

describe('public website pages', () => {
  it('serves every page with its own title, description and canonical link', async () => {
    for (const path of NEW_PAGES) {
      const page = SITE_PAGES.find((p) => p.path === path)!;
      expect(page, path).toBeDefined();
      const r = await fetch(`${API}${path}`);
      expect(r.status, path).toBe(200);
      expect(r.headers.get('content-type')).toContain('text/html');
      expect(r.headers.get('x-robots-tag')).toBeNull();
      const html = await r.text();
      const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
      expect(html, path).toContain(`<title>${esc(page.title)}</title>`);
      expect(html, path).toContain(`<meta name="description" content="${esc(page.description)}"`);
      expect(html, path).toMatch(new RegExp(`<link rel="canonical" href="[^"]+${path}"`));
      expect(html).toContain('<div id="root">');
    }
  });

  it('tolerates a trailing slash and query strings', async () => {
    expect(await (await fetch(`${API}/about/`)).text()).toContain('<title>About Conspectus</title>');
    // The home page gets its meta tags too (it used to be served as the raw index.html).
    expect(await (await fetch(`${API}/`)).text()).toContain(`<link rel="canonical" href="${process.env.PUBLIC_BASE_URL ?? 'http://conspectus.localhost:8080'}/" />`);
    expect(await (await fetch(`${API}/docs?x=1#y`)).text()).toContain('<title>Developer documentation · Conspectus</title>');
  });

  it('has no pricing: /pricing redirects to the free page (ADR 0042)', async () => {
    const r = await fetch(`${API}/pricing`, { redirect: 'manual' });
    expect(r.status).toBe(301);
    expect(r.headers.get('location')).toBe('/free');
    const free = await (await fetch(`${API}/free`)).text();
    expect(free).toContain('<title>Free to use · Conspectus</title>');
    const sitemap = await (await fetch(`${API}/sitemap.xml`)).text();
    expect(sitemap).not.toContain('/pricing<');
  });

  it('lists public pages in the sitemap and robots.txt, never private ones', async () => {
    const sitemap = await (await fetch(`${API}/sitemap.xml`)).text();
    for (const p of [...NEW_PAGES, '/free', '/demo', '/status']) expect(sitemap, p).toMatch(new RegExp(`<loc>[^<]+${p}</loc>`));
    for (const p of ['/app', '/admin', '/login', '/p/']) expect(sitemap).not.toContain(`${p}<`);
    const robots = await (await fetch(`${API}/robots.txt`)).text();
    for (const p of NEW_PAGES) expect(robots).toContain(`Allow: ${p}\n`);
    expect(robots).toContain('Disallow: /app');
    expect(robots).toContain('Disallow: /api/');
  });

  it('escapes metadata it injects', () => {
    const html = '<title>x</title><meta name="description" content="d"><meta property="og:title" content="t"><meta property="og:description" content="d">';
    const out = withPageMeta(html, { path: '/a', title: 'A <b> & "c"', description: '"><script>' }, 'https://h');
    expect(out).toContain('<title>A &lt;b&gt; &amp; &quot;c&quot;</title>');
    expect(out).toContain('content="&quot;&gt;&lt;script&gt;"');
    expect(out).not.toContain('<script>');
  });

  it('ships the page content in the web bundle', async () => {
    const html = await (await fetch(`${API}/`)).text();
    const scripts = [...html.matchAll(/src="(\/assets\/[^"]+\.js)"/g)].map((m) => m[1]);
    const main = (await Promise.all(scripts.map(async (s) => (await fetch(`${API}${s}`)).text()))).join('\n');
    const chunks = [...main.matchAll(/["'`]\.\/(site-[\w-]+\.js)["'`]/g)].map((m) => `/assets/${m[1]}`);
    expect(chunks.length, 'site pages are a separate lazy chunk').toBeGreaterThan(0);
    const js = main + (await Promise.all([...new Set(chunks)].map(async (c) => (await fetch(`${API}${c}`)).text()))).join('\n');
    for (const text of ['Measured, not assumed.', 'Hire Baseem', 'Terms of Service', 'Connect your devices.', 'No warranty and limitation of liability']) expect(js, text).toContain(text);
  });
});
