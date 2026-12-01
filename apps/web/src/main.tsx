import { createRoot } from 'react-dom/client';
import { useEffect, useState, type ReactNode } from 'react';
import './styles.css';
import { api, navigate } from './api';
import { Logo } from './Logo';
import { Landing } from './pages/Landing';
import { Login } from './pages/Login';
import { Dashboard } from './pages/Dashboard';
import { EventPage } from './pages/EventPage';

export interface User { id: string; email: string }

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
      <header className="topbar">
        <a href="/app" onClick={(e) => { e.preventDefault(); navigate('/app'); }} className="brand"><Logo size={26} /> Conspectus</a>
        <nav>
          <span className="muted">{user.email}</span>
          <button className="ghost" onClick={async () => { await api.post('/api/auth/logout'); onLogout(); navigate('/'); }}>Sign out</button>
        </nav>
      </header>
      <main className="content">{children}</main>
    </div>
  );
}

function App() {
  const path = useRoute();
  const [user, setUser] = useState<User | null | undefined>(undefined);
  useEffect(() => {
    api.get('/api/auth/me').then((r) => setUser(r.user), () => setUser(null));
  }, []);

  if (path === '/' || path === '') return <Landing signedIn={!!user} />;
  if (path === '/login') return <Login onLogin={(u) => { setUser(u); navigate('/app'); }} />;
  if (user === undefined) return <div className="center muted">Loading…</div>;
  if (user === null) {
    queueMicrotask(() => navigate('/login'));
    return null;
  }
  const m = path.match(/^\/app\/events\/([0-9a-f-]{36})/);
  return (
    <Shell user={user} onLogout={() => setUser(null)}>
      {m ? <EventPage id={m[1]} /> : <Dashboard />}
    </Shell>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
