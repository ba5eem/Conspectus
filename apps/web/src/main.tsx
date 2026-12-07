import { createRoot } from 'react-dom/client';
import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import './styles.css';
import { ThemeToggle } from './theme';
import { api, navigate } from './api';
import { Logo } from './Logo';
import { Landing } from './pages/Landing';
import { FeedbackButton } from './Feedback';
import { usePageMeta } from './site/Site';
import { RouteBoundary } from './RouteBoundary';

/*
 * Route-level code splitting (#70): only the landing page is in the entry chunk. The map (MapLibre),
 * the event workspace, research, admin and demo pages load when their route is first opened.
 */
const named = <K extends string, M extends Record<K, any>>(load: () => Promise<M>, key: K) => lazy(() => load().then((m) => ({ default: m[key] })));
const SiteRouter = lazy(() => import('./site/index'));
const Login = named(() => import('./pages/Login'), 'Login');
const Dashboard = named(() => import('./pages/Dashboard'), 'Dashboard');
const AccountPage = named(() => import('./pages/Account'), 'AccountPage');
const EventPage = named(() => import('./pages/EventPage'), 'EventPage');
const PublicEvent = named(() => import('./pages/PublicEvent'), 'PublicEvent');
const AdminPage = named(() => import('./pages/Admin'), 'AdminPage');
const StatusPage = named(() => import('./pages/Status'), 'StatusPage');
const DemoList = named(() => import('./pages/Demo'), 'DemoList');
const DemoViewer = named(() => import('./pages/Demo'), 'DemoViewer');
/** Public website pages (S32); keep in sync with site/index.tsx. */
const SITE_PATHS = new Set(['/about', '/engineering', '/technology', '/benchmarks', '/security', '/privacy', '/terms', '/docs', '/use-cases', '/hire', '/contact', '/free']);

export interface User { id: string; email: string; platformAdmin?: boolean }

function useRoute(): string {
  const [path, setPath] = useState(location.pathname);
  useEffect(() => {
    const on = () => setPath(location.pathname);
    window.addEventListener('popstate', on);
    return () => window.removeEventListener('popstate', on);
  }, []);
  return path;
}

function Shell({ user, children, onLogout }: { user: User; children: ReactNode; onLogout: () => void }) {
  return (
    <div className="shell">
      <a className="skip-link" href="#main">Skip to content</a>
      <header className="topbar">
        <a href="/app" onClick={(e) => { e.preventDefault(); navigate('/app'); }} className="brand" aria-label="Conspectus: your events"><Logo size={24} /> <span className="brand-word">Conspectus</span></a>
        <nav>
          {user.platformAdmin && <a href="/admin" onClick={(e) => { e.preventDefault(); navigate('/admin'); }} data-testid="admin-link">Admin</a>}
          <InstallButton />
          <FeedbackButton />
          <a href="/status">Status</a>
          <ThemeToggle />
          <a href="/app/account" className="muted user-email" data-testid="account-link" onClick={(e) => { e.preventDefault(); navigate('/app/account'); }} aria-label={`Account: ${user.email}`}><span className="ue-full">{user.email}</span><span className="ue-short">Account</span></a>
          <button className="ghost" onClick={async () => { await api.post('/api/auth/logout'); onLogout(); navigate('/'); }}>Sign out</button>
        </nav>
      </header>
      <MaintenanceBanner />
      <main className="content" id="main" tabIndex={-1}>{children}</main>
    </div>
  );
}

/** "Install app" when the browser offers it (ADR 0024). */
function InstallButton() {
  const [prompt, setPrompt] = useState<any>(null);
  useEffect(() => {
    const on = (e: Event) => { e.preventDefault(); setPrompt(e); };
    window.addEventListener('beforeinstallprompt', on);
    return () => window.removeEventListener('beforeinstallprompt', on);
  }, []);
  if (!prompt) return null;
  return <button className="ghost" data-testid="install-app" onClick={async () => { prompt.prompt(); await prompt.userChoice.catch(() => null); setPrompt(null); }}>Install app</button>;
}

/** Operator notices (ADR 0019): maintenance and paused sign-ups/creation. */
function MaintenanceBanner() {
  const [p, setP] = useState<any>(null);
  useEffect(() => { api.get('/api/platform').then(setP, () => {}); }, []);
  if (!p?.maintenance.enabled) return null;
  return <div className="banner-maintenance" data-testid="maintenance-banner">{p.maintenance.message || 'Conspectus is under maintenance. Data from devices is still being received.'}</div>;
}

/** Where to go after signing in (e.g. an event host link opened while signed out). */
function rememberNext(path: string) {
  try { if (path.startsWith('/app/') || path === '/admin') sessionStorage.setItem('cx_next', path); } catch { /* storage unavailable */ }
}
function takeNext(): string | null {
  try { const p = sessionStorage.getItem('cx_next'); sessionStorage.removeItem('cx_next'); return p; } catch { return null; }
}

/** /app/e/<slug>: target of https://<slug>.<domain>/ (ADR 0011). Owner-only lookup. */
function OpenBySlug({ slug }: { slug: string }) {
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    api.get(`/api/events/by-slug/${slug}`).then((r) => history.replaceState(null, '', `/app/events/${r.id}`), () => setMissing(true))
      .then(() => window.dispatchEvent(new PopStateEvent('popstate')));
  }, [slug]);
  return missing
    ? <div className="card"><h2>Event not found</h2><p className="muted">No event called <code>{slug}</code> in your account.</p><a href="/app">Back to your events</a></div>
    : <div className="center muted">Opening {slug}…</div>;
}

/** Authenticated and operational pages are never indexed (SPEC §22); public pages are. */
function useRobots(path: string) {
  useEffect(() => {
    const privatePath = path.startsWith('/app') || path.startsWith('/admin') || path === '/login' || path.startsWith('/p/') || path.startsWith('/demo/');
    let m = document.querySelector('meta[name="robots"]');
    if (!m) { m = document.createElement('meta'); m.setAttribute('name', 'robots'); document.head.appendChild(m); }
    m.setAttribute('content', privatePath ? 'noindex, nofollow' : 'index, follow');
  }, [path]);
}

function App() {
  const route = useRoute();
  const path = route.length > 1 ? route.replace(/\/$/, '') : route;
  useRobots(path);
  usePageMeta(path);
  const [user, setUser] = useState<User | null | undefined>(undefined);
  useEffect(() => {
    api.get('/api/auth/me').then((r) => setUser(r.user), () => setUser(null));
  }, []);

  if (path === '/' || path === '') return <Landing signedIn={!!user} />;
  if (SITE_PATHS.has(path)) return <Suspense fallback={<div className="center muted">Loading…</div>}><SiteRouter path={path} signedIn={!!user} /></Suspense>;
  if (path === '/status') return <StatusPage />;
  if (path === '/pricing') { queueMicrotask(() => { history.replaceState(null, '', '/free'); dispatchEvent(new PopStateEvent('popstate')); }); return null; }
  if (path === '/demo') return <DemoList />;
  const demo = path.match(/^\/demo\/([a-z-]{3,30})$/);
  if (demo) return <DemoViewer id={demo[1]} />;
  const pub = path.match(/^\/p\/([a-z0-9-]{3,40})$/);
  if (pub) return <PublicEvent slug={pub[1]} />;
  if (path === '/login') return <Login onLogin={(u) => { setUser(u); navigate(takeNext() ?? '/app'); }} />;
  if (user === undefined) return <div className="center muted">Loading…</div>;
  if (user === null) {
    rememberNext(path);
    queueMicrotask(() => navigate('/login'));
    return null;
  }
  if (path === '/app/account') return <Shell user={user} onLogout={() => setUser(null)}><AccountPage email={user.email} onDeleted={() => { setUser(null); navigate('/'); }} /></Shell>;
  if (path === '/admin') return <Shell user={user} onLogout={() => setUser(null)}>{user.platformAdmin ? <AdminPage /> : <div className="card"><h2>Not found</h2></div>}</Shell>;
  const bySlug = path.match(/^\/app\/e\/([a-z0-9-]{3,40})$/);
  if (bySlug) return <Shell user={user} onLogout={() => setUser(null)}><OpenBySlug slug={bySlug[1]} /></Shell>;
  const m = path.match(/^\/app\/events\/([0-9a-f-]{36})/);
  return (
    <Shell user={user} onLogout={() => setUser(null)}>
      {m ? <EventPage id={m[1]} /> : <Dashboard />}
    </Shell>
  );
}

createRoot(document.getElementById('root')!).render(<RouteBoundary><App /></RouteBoundary>);

// Installable app (ADR 0024): register the service worker (static shell + offline page only).
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  window.addEventListener('load', () => { navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {}); });
}
