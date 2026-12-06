/**
 * Public website pages (S32): one list shared by the web app (document title and description on
 * navigation), and the API (per-route <title>/<meta> in the served HTML, sitemap.xml and robots.txt), so a
 * page's metadata is defined once.
 */
export interface SitePage { path: string; title: string; description: string; sitemap: boolean }

export const SITE_PAGES: SitePage[] = [
  { path: '/', title: 'Conspectus: on-demand IoT monitoring and research infrastructure', sitemap: true,
    description: 'Temporary, isolated environments for IoT field experiments: live maps, custom telemetry, alerts, playback, analytics and complete data exports, destroyed with a signed receipt.' },
  { path: '/about', title: 'About Conspectus', sitemap: true,
    description: 'Why Conspectus exists: temporary common operating pictures for university and field research, without permanent infrastructure. Mission, philosophy and vision.' },
  { path: '/use-cases', title: 'Use cases · Conspectus', sitemap: true,
    description: 'How researchers can use Conspectus for drone research, robotics, environmental monitoring, GPS tracking, wireless sensor networks, search-and-rescue exercises and field experiments.' },
  { path: '/free', title: 'Free to use · Conspectus', sitemap: true,
    description: 'Built for people, not profit. Conspectus is free to use: no ads, no tracking, no subscriptions, no in-app purchases. Fair limits: up to 100 devices per event, three days live, full exports.' },
  { path: '/docs', title: 'Developer documentation · Conspectus', sitemap: true,
    description: 'Connect devices to Conspectus over HTTPS, WebSocket, MQTT or LoRaWAN: authentication, telemetry schemas, API examples, SDKs, offline buffering and troubleshooting.' },
  { path: '/engineering', title: 'Engineering · Conspectus', sitemap: true,
    description: 'How Conspectus is built: per-event container stacks, an orchestrator with leases and reconciliation, durable multi-protocol ingestion, live geospatial push and verified destruction.' },
  { path: '/technology', title: 'Technology · Conspectus', sitemap: true,
    description: 'The technologies behind Conspectus and why they were chosen, with the tradeoffs and alternatives recorded in its architecture decision records.' },
  { path: '/benchmarks', title: 'Benchmarks · Conspectus', sitemap: true,
    description: 'Measured performance of Conspectus: ingestion latency, throughput, memory per event, provisioning, playback and exports, with environment, method and limitations stated.' },
  { path: '/security', title: 'Security · Conspectus', sitemap: true,
    description: 'How Conspectus protects research events: passwordless sign-in, role-based access, isolated event environments, per-device credentials, TLS and verified destruction.' },
  { path: '/privacy', title: 'Privacy · Conspectus', sitemap: true,
    description: 'What Conspectus collects, why, how long it is kept, who owns research data, and how events are exported and deleted.' },
  { path: '/terms', title: 'Terms of Service · Conspectus', sitemap: true,
    description: 'Terms for Conspectus: acceptable use, infrastructure limits, availability, researcher responsibilities, retention and exports.' },
  { path: '/hire', title: 'Hire Baseem · the developer behind Conspectus', sitemap: true,
    description: 'Baseem, the developer behind Cyclebyte and Conspectus: backend, cloud infrastructure, DevOps, IoT and geospatial systems. Available for roles, consulting and collaborations.' },
  { path: '/contact', title: 'Contact · Conspectus', sitemap: true,
    description: 'Contact Conspectus about research events, partnerships, technical support or professional opportunities.' },
  { path: '/demo', title: 'Live demo · Conspectus', sitemap: true,
    description: 'Open a live Conspectus operating picture with simulated drones, sensors and robots, without signing up.' },
  { path: '/status', title: 'Status · Conspectus', sitemap: true,
    description: 'Current status and recent uptime of the Conspectus services.' },
];

/**
 * The iPhone app's App Store ID (App Store Connect → App Information → Apple ID, digits only). While it is null, the
 * website shows no "get the app" section or link and no Safari app banner; set it once the app is on the App Store.
 */
export const IOS_APP_ID: string | null = "6843213993";
export const iosAppUrl = (id: string | null = IOS_APP_ID) => (id ? `https://apps.apple.com/app/id${id}` : null);

export const sitePage = (path: string): SitePage | undefined => SITE_PAGES.find((p) => p.path === path);

/** Puts a page's title, description and canonical URL into the app's index.html (escaped). */
const escHtml = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export function withPageMeta(html: string, page: { path: string; title: string; description: string }, base: string): string {
  const t = escHtml(page.title), d = escHtml(page.description);
  return html
    .replace(/<title>[^<]*<\/title>/, `<title>${t}</title>\n    <link rel="canonical" href="${escHtml(base + page.path)}" />`
      // Safari on iPhone shows its own "Open in the App Store" banner for this tag.
      + (IOS_APP_ID ? `\n    <meta name="apple-itunes-app" content="app-id=${escHtml(IOS_APP_ID)}" />` : ''))
    .replace(/(<meta name="description" content=")[^"]*/, `$1${d}`)
    .replace(/(<meta property="og:title" content=")[^"]*/, `$1${t}`)
    .replace(/(<meta property="og:description" content=")[^"]*/, `$1${d}`);
}
