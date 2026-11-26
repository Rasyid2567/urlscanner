export function BrandLogo({ size = 34 }: { size?: number }) {
  return (
    <div
      style={{ width: size, height: size }}
      className="flex shrink-0 items-center justify-center rounded-[9px] border border-[var(--brand-500)]/25 bg-[var(--active)]"
      aria-hidden="true"
    >
      <svg
        width={Math.round(size * 0.64)}
        height={Math.round(size * 0.64)}
        viewBox="0 0 24 24"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
      >
        {/* Scanner corner brackets */}
        <path
          d="M4 8.5V6a2 2 0 0 1 2-2h2.5M15.5 4H18a2 2 0 0 1 2 2v2.5M20 15.5V18a2 2 0 0 1-2 2h-2.5M8.5 20H6a2 2 0 0 1-2-2v-2.5"
          stroke="var(--brand-500)"
          strokeWidth="2"
          strokeLinecap="round"
        />
        {/* Web node ring & meridian */}
        <circle
          cx="12"
          cy="12"
          r="4.25"
          stroke="var(--text)"
          strokeOpacity="0.85"
          strokeWidth="1.6"
        />
        <ellipse
          cx="12"
          cy="12"
          rx="2.1"
          ry="4.25"
          stroke="var(--text)"
          strokeOpacity="0.55"
          strokeWidth="1.3"
        />
        {/* Active horizontal scan beam */}
        <line
          x1="5.5"
          y1="12"
          x2="18.5"
          y2="12"
          stroke="var(--brand-500)"
          strokeWidth="1.9"
          strokeLinecap="round"
        />
        <circle cx="12" cy="12" r="1.5" fill="var(--brand-500)" />
      </svg>
    </div>
  );
}
