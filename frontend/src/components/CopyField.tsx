import { useState } from "react";

// A labeled value a contributor needs to copy out and independently verify
// (a commitment hash, a root) -- not just display.
export function CopyField({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // clipboard API unavailable (e.g. insecure context) -- value is still
      // visible and selectable, so this isn't a dead end, just not one-click.
    }
  }

  return (
    <div className="flex items-center justify-between gap-3 py-1.5">
      <span className="shrink-0 text-xs text-ink-faint">{label}</span>
      <button
        onClick={copy}
        title={value}
        className="tabular max-w-[65%] truncate text-right text-xs text-ink transition-colors hover:text-tag"
      >
        {copied ? "Copied" : value}
      </button>
    </div>
  );
}
