import { useState } from 'react';
import { api, ApiError, errorText } from '../api';

/** Account page (I1, ADR 0040): who you're signed in as, and deleting the account. */
export function AccountPage({ email, onDeleted }: { email: string; onDeleted: () => void }) {
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [openEvents, setOpenEvents] = useState<{ id: string; name: string }[]>([]);

  async function remove(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError(''); setOpenEvents([]);
    try {
      await api.post('/api/account/delete', { email: confirm });
      onDeleted();
    } catch (err) {
      if (err instanceof ApiError && err.body?.error === 'owns_open_events') setOpenEvents(err.body.events ?? []);
      setError(errorText(err));
    } finally { setBusy(false); }
  }

  return (
    <div className="account-page">
      <h1>Account</h1>
      <section className="card">
        <h2>Signed in as</h2>
        <p data-testid="account-email"><strong>{email}</strong></p>
        <p className="small muted">You sign in with a one-time code sent to this address. There is no password.</p>
      </section>
      <section className="card danger-zone" data-testid="delete-account">
        <h2>Delete account</h2>
        <p className="small">This deletes your account and removes you from every event you were invited to. If you also use the Conspectus iPhone app, you'll be signed out there too. It can't be undone.</p>
        <p className="small muted">Events you own must be cancelled or deleted first; data in finished events was already deleted with them. Deletion receipts and the security log keep a record that the account existed, without your email address.</p>
        <form onSubmit={remove}>
          <label>Type your email address to confirm
            <input type="email" autoComplete="off" value={confirm} onChange={(e) => setConfirm(e.target.value)} data-testid="delete-confirm" />
          </label>
          <button className="danger" type="submit" disabled={busy || confirm.trim().toLowerCase() !== email}>{busy ? 'Deleting…' : 'Delete my account'}</button>
        </form>
        {error && <p className="error small" role="alert">{error}</p>}
        {openEvents.length > 0 && (
          <ul className="small" data-testid="open-events">{openEvents.map((ev) => <li key={ev.id}><a href={`/app/events/${ev.id}`}>{ev.name}</a></li>)}</ul>
        )}
      </section>
    </div>
  );
}
