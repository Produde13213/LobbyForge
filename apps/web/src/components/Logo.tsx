interface LogoProps {
  size?: 'sm' | 'md' | 'lg';
  withText?: boolean;
}

export function LogoMark({ size = 34 }: { size?: number }) {
  return (
    <svg className="logo-mark" width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <defs>
        <linearGradient id="lf-flame" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#ffb347" />
          <stop offset="1" stopColor="#ff5a1f" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="16" fill="#0d111b" />
      <rect x="1" y="1" width="62" height="62" rx="15" fill="none" stroke="url(#lf-flame)" strokeOpacity="0.55" strokeWidth="2" />
      <path
        d="M32 9c2.4 7.6 11 11.6 11 22.4C43 40.2 38.1 47 32 47s-11-6.8-11-15.6c0-3.7 1.5-6.6 4-9.2.3 3.7 1.9 5.7 4 7.1-.6-7.2 1-14.9 3-20.3Z"
        fill="url(#lf-flame)"
      />
      <path
        d="M32 53c-6.4 0-11.4-3.6-12.6-8.8 2.5 1.6 5 2.2 7.4 1.9-2.4-2.3-3.3-5.1-2.9-8.6 2 3.4 5 5.7 8.1 7.4 3.1-1.7 6.1-4 8.1-7.4.4 3.5-.5 6.3-2.9 8.6 2.4.3 4.9-.3 7.4-1.9C43.4 49.4 38.4 53 32 53Z"
        fill="#ffd9a8"
        fillOpacity="0.9"
      />
    </svg>
  );
}

export function Logo({ size = 'md', withText = true }: LogoProps) {
  const px = size === 'sm' ? 28 : size === 'lg' ? 40 : 34;
  return (
    <span className={`logo logo-${size}`}>
      <LogoMark size={px} />
      {withText && (
        <span className="logo-text">
          Lobby<span className="logo-accent">Forge</span>
        </span>
      )}
    </span>
  );
}
