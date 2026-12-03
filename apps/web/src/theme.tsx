import { useEffect, useState } from 'react';

/** Light/dark theme (S26): system by default, or forced; stored per browser, applied before first paint by index.html. */
export type ThemePref = 'system' | 'light' | 'dark';
const KEY = 'cx-theme';
export const readTheme = (): ThemePref => { try { const v = localStorage.getItem(KEY); return v === 'light' || v === 'dark' ? v : 'system'; } catch { return 'system'; } };
export const effectiveTheme = (pref: ThemePref = readTheme()): 'light' | 'dark' =>
  pref !== 'system' ? pref : (typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');

export function applyTheme(pref: ThemePref) {
  try { pref === 'system' ? localStorage.removeItem(KEY) : localStorage.setItem(KEY, pref); } catch { /* private mode */ }
  if (pref === 'system') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', pref);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', effectiveTheme(pref) === 'dark' ? '#070a0f' : '#18212d');
  window.dispatchEvent(new CustomEvent('cx-theme', { detail: effectiveTheme(pref) }));
}

export function useTheme(): [ThemePref, (p: ThemePref) => void, 'light' | 'dark'] {
  const [pref, setPref] = useState<ThemePref>(readTheme());
  const [eff, setEff] = useState(effectiveTheme(pref));
  useEffect(() => {
    const on = () => setEff(effectiveTheme(readTheme()));
    const mq = matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', on); window.addEventListener('cx-theme', on);
    return () => { mq.removeEventListener('change', on); window.removeEventListener('cx-theme', on); };
  }, []);
  return [pref, (p) => { setPref(p); applyTheme(p); }, eff];
}

export function ThemeToggle() {
  const [pref, set] = useTheme();
  const next: Record<ThemePref, ThemePref> = { system: 'light', light: 'dark', dark: 'system' };
  const label: Record<ThemePref, string> = { system: 'Theme: system', light: 'Theme: light', dark: 'Theme: dark' };
  return <button type="button" className="ghost small-btn theme-toggle" onClick={() => set(next[pref])} aria-label={`${label[pref]}. Switch to ${next[pref]}`} data-testid="theme-toggle"><span className="tt-prefix">Theme: </span>{pref}</button>;
}
