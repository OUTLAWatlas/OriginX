import { formatTimestamp } from "../lib/format";

export interface CustodyStep {
  key: string;
  label: string;
  status: "done" | "active" | "pending" | "rejected";
  detail?: string;
  timestamp?: number;
}

const NODE_CLASS: Record<CustodyStep["status"], string> = {
  done: "border-tag bg-tag",
  active: "border-custody bg-ground-raised animate-pulse",
  rejected: "border-tag-ink bg-tag-ink",
  pending: "border-rule-strong bg-ground-raised",
};

export function CustodyChain({ steps }: { steps: CustodyStep[] }) {
  return (
    <ol className="flex flex-col">
      {steps.map((step, i) => (
        <li key={step.key} className="flex gap-4">
          <div className="flex flex-col items-center">
            <span className={`mt-1 h-2.5 w-2.5 shrink-0 rounded-full border-2 ${NODE_CLASS[step.status]}`} />
            {i < steps.length - 1 && <span className="w-px flex-1 bg-rule" />}
          </div>
          <div className={`flex-1 ${i < steps.length - 1 ? "pb-6" : ""}`}>
            <div className="flex items-baseline justify-between gap-3">
              <span className={`text-sm font-medium ${step.status === "pending" ? "text-ink-faint" : "text-ink"}`}>
                {step.label}
              </span>
              {step.timestamp !== undefined && (
                <span className="tabular shrink-0 text-xs text-ink-faint">{formatTimestamp(step.timestamp)}</span>
              )}
            </div>
            {step.detail && <p className="mt-0.5 text-xs leading-snug text-ink-soft">{step.detail}</p>}
          </div>
        </li>
      ))}
    </ol>
  );
}
