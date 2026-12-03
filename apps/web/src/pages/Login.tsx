import { useState } from 'react';
import { api, errorText, navigate } from '../api';
import { Logo } from '../Logo';
import type { User } from '../main';

export function Login({ onLogin }: { onLogin: (u: User) => void }) {
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      if (!sent) {
        await api.post('/api/auth/request-code', { email });
        setSent(true);
      } else {
        const r = await api.post('/api/auth/verify', { email, code });
        onLogin(r.user);
      }
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="center">
      <form className="card auth" onSubmit={submit}>
        <a href="/" onClick={(e) => { e.preventDefault(); navigate('/'); }} className="brand"><Logo size={30} /> Conspectus</a>
        <h2>{sent ? 'Check your email' : 'Sign in'}</h2>
        <p className="muted">
          {sent ? `We sent a 6-digit code to ${email}. It expires in 10 minutes.` : 'No passwords. We email you a one-time code.'}
        </p>
        {!sent ? (
          <label>Email<input type="email" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@university.edu" /></label>
        ) : (
          <label>Code<input inputMode="numeric" pattern="\d{6}" maxLength={6} required autoFocus value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} placeholder="123456" /></label>
        )}
        {error && <p className="error">{error}</p>}
        <button disabled={busy}>{busy ? 'Please wait…' : sent ? 'Verify and sign in' : 'Email me a code'}</button>
        {sent && <button type="button" className="ghost" onClick={() => { setSent(false); setCode(''); }}>Use a different email</button>}
        {/localhost$/.test(window.location.hostname) && (
          <p className="muted small">Local development: codes arrive in Mailpit at <a href="http://localhost:8025" target="_blank" rel="noreferrer">localhost:8025</a>.</p>
        )}
      </form>
    </div>
  );
}
