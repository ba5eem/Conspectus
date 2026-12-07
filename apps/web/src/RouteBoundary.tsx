import { Component, Suspense, type ReactNode } from 'react';

/**
 * Loading and failure states for route chunks loaded on demand (#70). A chunk that can't be fetched
 * (offline, or a deploy replaced it) shows a plain message with a retry instead of a blank page.
 */
export class RouteBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError(e: unknown) {
    return isChunkError(e) ? { failed: true } : null;
  }
  componentDidCatch(e: unknown) { if (!isChunkError(e)) throw e; }
  render() {
    if (this.state.failed) {
      return (
        <div className="center" role="alert" data-testid="chunk-error">
          <div className="card">
            <h2>This page couldn't load</h2>
            <p className="muted">{navigator.onLine === false ? 'You appear to be offline. Reconnect and try again.' : 'Part of the app failed to download. Try again.'}</p>
            <button onClick={() => location.reload()}>Try again</button>
          </div>
        </div>
      );
    }
    return <Suspense fallback={<div className="center muted">Loading…</div>}>{this.props.children}</Suspense>;
  }
}

export function isChunkError(e: unknown): boolean {
  const m = String((e as Error | undefined)?.message ?? e);
  return /dynamically imported module|Importing a module script failed|Failed to fetch|error loading dynamically|ChunkLoadError/i.test(m);
}
