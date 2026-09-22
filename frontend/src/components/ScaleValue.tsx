interface ScaleValueProps {
  label: string;
  value: number;
  min: number;
  max: number;
  format?: (v: number) => string;
  unit?: string;
}

// Every measured value renders against a fixed calibrated scale, never as a
// bare number -- the discipline borrowed from the Signal Bench challenger
// during shape (see .impeccable/surfaces/...contributorportal-tsx.md).
export function ScaleValue({ label, value, min, max, format, unit }: ScaleValueProps) {
  const span = max - min || 1;
  const pct = ((Math.min(Math.max(value, min), max) - min) / span) * 100;
  const fmt = format ?? ((v: number) => v.toFixed(4));

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-[11px] font-medium uppercase tracking-wider text-ink-faint">{label}</span>
        <span className="tabular text-sm font-medium text-ink">
          {fmt(value)}
          {unit ? <span className="ml-1 text-ink-faint">{unit}</span> : null}
        </span>
      </div>
      <svg viewBox="0 0 200 14" className="h-3.5 w-full overflow-visible" preserveAspectRatio="none">
        <line x1={0} y1={13} x2={200} y2={13} stroke="var(--color-rule)" strokeWidth={1} />
        {Array.from({ length: 11 }, (_, i) => i).map((i) => (
          <line
            key={i}
            x1={i * 20}
            y1={i % 5 === 0 ? 4 : 8}
            x2={i * 20}
            y2={13}
            stroke="var(--color-rule-strong)"
            strokeWidth={i % 5 === 0 ? 1 : 0.75}
          />
        ))}
        <line
          x1={(pct / 100) * 200}
          y1={0}
          x2={(pct / 100) * 200}
          y2={13}
          stroke="var(--color-tag)"
          strokeWidth={2}
          strokeLinecap="round"
        />
      </svg>
      <div className="flex justify-between text-[10px] tabular text-ink-faint">
        <span>{fmt(min)}</span>
        <span>{fmt(max)}</span>
      </div>
    </div>
  );
}
