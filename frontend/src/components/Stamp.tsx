import { useId } from "react";

interface StampProps {
  label: string;
  size?: number;
  tone?: "tag" | "custody" | "ok";
}

const TONE_VAR: Record<NonNullable<StampProps["tone"]>, string> = {
  tag: "var(--color-tag)",
  custody: "var(--color-custody)",
  ok: "var(--color-ok)",
};

// A genuine ink-impression mark, not a badge: an SVG displacement filter
// roughens the ring so it reads as struck, not drawn. Plays the completion
// animation once, on mount -- see .stamp-enter in index.css.
export function Stamp({ label, size = 56, tone = "tag" }: StampProps) {
  const filterId = useId();
  const color = TONE_VAR[tone];

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      className="stamp-enter shrink-0"
      style={{ transform: "rotate(-7deg)" }}
      role="img"
      aria-label={label}
    >
      <defs>
        <filter id={filterId} x="-20%" y="-20%" width="140%" height="140%">
          <feTurbulence type="fractalNoise" baseFrequency={0.85} numOctaves={2} seed={3} result="noise" />
          <feDisplacementMap in="SourceGraphic" in2="noise" scale={2.4} />
        </filter>
      </defs>
      <g filter={`url(#${filterId})`}>
        <circle cx={32} cy={32} r={28.5} fill="none" stroke={color} strokeWidth={2.5} />
        <circle cx={32} cy={32} r={22.5} fill="none" stroke={color} strokeWidth={1} />
        <text
          x={32}
          y={36.5}
          textAnchor="middle"
          fontSize={10.5}
          fontFamily="var(--font-mono)"
          fontWeight={600}
          fill={color}
          letterSpacing={0.4}
        >
          {label}
        </text>
      </g>
    </svg>
  );
}
