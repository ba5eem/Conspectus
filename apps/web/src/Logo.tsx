/** Conspectus mark: a survey reticle over a field of points. */
export function Logo({ size = 32 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" className="logo">
      <circle cx="16" cy="16" r="13" fill="none" stroke="currentColor" strokeWidth="2" opacity="0.9" />
      <circle cx="16" cy="16" r="7" fill="none" stroke="currentColor" strokeWidth="1.5" opacity="0.55" />
      <path d="M16 1v6M16 25v6M1 16h6M25 16h6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      <circle cx="16" cy="16" r="2.4" fill="var(--accent)" />
      <circle cx="21.5" cy="10.5" r="1.6" fill="var(--accent)" opacity="0.8" />
      <circle cx="10" cy="20.5" r="1.3" fill="var(--accent)" opacity="0.6" />
    </svg>
  );
}
