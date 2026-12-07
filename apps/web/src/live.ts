import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorText } from './api';

export type LiveMode = 'connecting' | 'live' | 'polling';

/**
 * Map state for an event: pushed over /api/events/:id/live (ADR 0010), with 2 s polling as the
 * fallback while the socket is down. Reconnects with backoff (1 s → 15 s); a close for an event
 * that is no longer live (4409), an ended session (4401) or a refused network or role (4403) stops reconnecting.
 */
export function useLiveState(eventId: string) {
  const [state, setState] = useState<any>(null);
  const [alerts, setAlerts] = useState<any[]>([]);
  const [mode, setMode] = useState<LiveMode>('connecting');
  const [error, setError] = useState('');
  const modeRef = useRef<LiveMode>('connecting');
  const setModeBoth = (m: LiveMode) => { modeRef.current = m; setMode(m); };

  const poll = useCallback(async () => {
    try {
      const [s, a] = await Promise.all([api.get(`/api/events/${eventId}/state`), api.get(`/api/events/${eventId}/alerts`)]);
      setState(s); setAlerts(a.alerts); setError('');
    } catch (e) { setError(errorText(e)); }
  }, [eventId]);

  useEffect(() => {
    let ws: WebSocket | null = null;
    let stopped = false;
    let retry = 1000;
    let reconnect: ReturnType<typeof setTimeout> | undefined;
    const pollTimer = setInterval(() => { if (modeRef.current !== 'live') void poll(); }, 2000);
    void poll(); // first paint without waiting for the socket

    const connect = () => {
      if (stopped || typeof WebSocket === 'undefined') { setModeBoth('polling'); return; }
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${proto}//${location.host}/api/events/${eventId}/live`);
      ws.onmessage = (e) => {
        const f = JSON.parse(String(e.data));
        if (f.type !== 'snapshot') return;
        setState(f.state); setAlerts(f.alerts); setError('');
        if (modeRef.current !== 'live') setModeBoth('live');
        retry = 1000;
      };
      ws.onclose = (e) => {
        ws = null;
        setModeBoth('polling');
        if (stopped || e.code === 4401 || e.code === 4403 || e.code === 4409) return;
        reconnect = setTimeout(connect, retry);
        retry = Math.min(retry * 2, 15_000);
      };
    };
    connect();
    return () => {
      stopped = true;
      clearInterval(pollTimer);
      clearTimeout(reconnect);
      ws?.close(1000, 'leaving');
    };
  }, [eventId, poll]);

  return { state, alerts, mode, error, refresh: poll };
}
