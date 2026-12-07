import { useState } from 'react';
import { api, errorText } from './api';

/**
 * Beta feedback (ADR 0020): bug, feature request, usability problem. Diagnostics are opt-in and
 * shown in full before sending; they contain only technical browser details, never research data.
 */
const recentErrors: string[] = [];
if (typeof window !== 'undefined') {
  window.addEventListener('error', (e) => { recentErrors.push(String(e.message).slice(0, 300)); if (recentErrors.length > 5) recentErrors.shift(); });
}

export function FeedbackButton() {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState('bug');
  const [message, setMessage] = useState('');
  const [withDiag, setWithDiag] = useState(false);
  const [done, setDone] = useState('');
  const [err, setErr] = useState('');
  const diagnostics = {
    userAgent: navigator.userAgent.slice(0, 300), viewport: `${window.innerWidth}x${window.innerHeight}`,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, language: navigator.language, path: location.pathname,
    time: new Date().toISOString(), ...(recentErrors.length ? { recentErrors: [...recentErrors] } : {}),
  };
  async function send() {
    try {
      await api.post('/api/feedback', { kind, message, page: location.pathname, ...(withDiag ? { diagnostics } : {}) });
      setDone('Thank you, your feedback was sent.'); setMessage(''); setErr('');
    } catch (e) { setErr(errorText(e)); }
  }
  return (
    <>
      <button className="ghost" data-testid="feedback-open" onClick={() => { setOpen(true); setDone(''); }}>Feedback</button>
      {open && (
        <div className="modal-backdrop" onClick={() => setOpen(false)}>
          <div className="card modal form" role="dialog" aria-label="Send feedback" onClick={(e) => e.stopPropagation()} data-testid="feedback-dialog">
            <h3>Send feedback</h3>
            {done ? <p data-testid="feedback-done">{done}</p> : (
              <>
                <label>Type<select value={kind} onChange={(e) => setKind(e.target.value)}>
                  <option value="bug">Something is broken (bug)</option><option value="feature">Feature request</option>
                  <option value="usability">Something is hard to use</option><option value="other">Other</option></select></label>
                <label>Message<textarea rows={5} value={message} maxLength={4000} onChange={(e) => setMessage(e.target.value)} placeholder="What happened, and what did you expect?" /></label>
                <p className="muted small">Please don't paste research data, device tokens or other secrets.</p>
                <label className="check small"><input type="checkbox" checked={withDiag} onChange={(e) => setWithDiag(e.target.checked)} data-testid="feedback-diag" /> Include technical diagnostics (shown below exactly as sent)</label>
                {withDiag && <pre className="small" data-testid="feedback-preview" tabIndex={0} role="region" aria-label="Diagnostics preview">{JSON.stringify(diagnostics, null, 2)}</pre>}
                {err && <p className="error small">{err}</p>}
              </>
            )}
            <div className="row">{!done && <button onClick={send} disabled={message.trim().length < 3} data-testid="feedback-send">Send</button>}<button className="ghost" onClick={() => setOpen(false)}>Close</button></div>
          </div>
        </div>
      )}
    </>
  );
}
