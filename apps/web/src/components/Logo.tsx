/** The DeadLetter mark: an envelope on the brand colour. */
export function LogoMark({ size = 26 }: { size?: number }) {
  return (
    <span
      aria-hidden
      className="inline-flex shrink-0 items-center justify-center rounded-[7px] bg-brand"
      style={{ width: size, height: size }}
    >
      <svg width={size * 0.54} height={size * 0.54} viewBox="0 0 16 16">
        <path
          d="M2 4.5h12v8H2z M2 4.5l6 4.5 6-4.5"
          fill="none"
          stroke="var(--brand-fg)"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}

export function Logo({ size }: { size?: number }) {
  return (
    <span className="inline-flex items-center gap-2.5 font-bold tracking-tight">
      <LogoMark size={size} />
      DeadLetter
    </span>
  );
}
