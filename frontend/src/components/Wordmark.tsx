interface WordmarkProps {
  /** Masthead on the public pages, compact in the portal's working chrome. */
  size?: "lg" | "sm";
  subtitle?: boolean;
}

// The X carries the one struck mark, the way a stamp sits on a filed document.
// It is the only place the accent is spent on the identity itself.
export function Wordmark({ size = "lg", subtitle = true }: WordmarkProps) {
  return (
    <div className="min-w-0">
      <div
        className={`font-semibold leading-none tracking-[-0.02em] text-ink ${
          size === "lg" ? "text-2xl sm:text-[28px]" : "text-lg"
        }`}
      >
        Origin<span className="text-tag">X</span>
      </div>
      {subtitle && (
        <div
          className={`font-medium uppercase tracking-[0.14em] text-ink-faint ${
            size === "lg" ? "mt-1.5 text-[10px]" : "mt-1 text-[9px]"
          }`}
        >
          Provenance Ledger
        </div>
      )}
    </div>
  );
}
