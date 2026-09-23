import { formatTagNumber } from "../lib/format";
import type { CustodyStep } from "./CustodyChain";

interface TagProps {
  tagNumber: number;
  title: string;
  steps: CustodyStep[];
  shapleyValue?: number;
  onSelect: () => void;
}

function stageDotClass(status: CustodyStep["status"]): string {
  switch (status) {
    case "done":
      return "bg-tag";
    case "active":
      return "bg-custody animate-pulse";
    case "rejected":
      return "bg-tag-ink";
    default:
      return "bg-rule-strong";
  }
}

export function Tag({ tagNumber, title, steps, shapleyValue, onSelect }: TagProps) {
  const currentStep = steps.find((s) => s.status === "active") ?? steps.findLast((s) => s.status === "done");

  return (
    <button
      onClick={onSelect}
      className="group relative flex w-full flex-wrap items-center gap-x-5 gap-y-2 border-b border-rule bg-ground-raised px-5 py-4 text-left transition-colors last:border-b-0 hover:bg-tag-soft/40"
    >
      {/* punch-hole motif, corner of the tag */}
      <span className="absolute left-2 top-2 h-2 w-2 rounded-full border border-rule-strong" aria-hidden="true" />

      <div className="shrink-0 border-r border-rule py-0.5 pl-2 pr-4">
        <div className="tabular whitespace-nowrap text-[13px] font-semibold tracking-wide text-tag">
          {formatTagNumber(tagNumber)}
        </div>
      </div>

      <div className="min-w-[140px] flex-1">
        <div className="truncate text-sm font-medium text-ink">{title}</div>
        <div className="mt-1.5 flex items-center gap-1.5">
          {steps.map((step) => (
            <span key={step.key} className={`h-1.5 w-1.5 rounded-full ${stageDotClass(step.status)}`} title={step.label} />
          ))}
          <span className="ml-2 text-xs text-ink-faint">{currentStep?.label ?? "Awaiting screening"}</span>
        </div>
      </div>

      {shapleyValue !== undefined && (
        <div className="tabular ml-auto shrink-0 text-right text-sm font-medium text-ink">
          {shapleyValue.toFixed(4)}
          <div className="text-[11px] font-normal text-ink-faint">Shapley score</div>
        </div>
      )}

      <span className="shrink-0 text-ink-faint transition-transform group-hover:translate-x-0.5" aria-hidden="true">
        →
      </span>
    </button>
  );
}
