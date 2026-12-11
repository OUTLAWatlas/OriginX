/**
 * The measured result, on one calibrated scale so the flatness is visible
 * rather than asserted. Figures come from oracle/eval/results/gas_benchmark.json,
 * produced by contracts/scripts/bench-gas.js against a local chain.
 */
const SCALE_MAX = 130_000;
const TARGET = 96_000;

const CASES = [
  { steps: 9, trees: 2, rounds: 4, gas: 92_984 },
  { steps: 63, trees: 8, rounds: 8, gas: 98_576 },
  { steps: 513, trees: 32, rounds: 14, gas: 103_404 },
  { steps: 4_095, trees: 128, rounds: 18, gas: 109_054 },
  { steps: 36_864, trees: 150, rounds: 23, gas: 111_646 },
];

export function GasLedger() {
  return (
    <div className="border border-rule bg-ground-raised">
      <div className="grid grid-cols-[auto_1fr] items-baseline gap-x-6 border-b border-rule px-5 py-3 sm:px-7">
        <span className="w-28 text-[11px] font-medium uppercase tracking-wider text-ink-faint sm:w-36">
          Evaluation trace
        </span>
        <span className="text-[11px] font-medium uppercase tracking-wider text-ink-faint">
          Gas to settle a dispute over it
        </span>
      </div>

      {CASES.map((c) => {
        const pct = (c.gas / SCALE_MAX) * 100;
        return (
          <div
            key={c.steps}
            className="grid grid-cols-[auto_1fr] items-center gap-x-6 border-b border-rule px-5 py-4 last:border-b-0 sm:px-7"
          >
            <div className="w-28 sm:w-36">
              <div className="tabular text-sm font-medium text-ink">{c.steps.toLocaleString()} steps</div>
              <div className="mt-0.5 text-[11px] text-ink-faint">
                <span className="tabular">{c.trees}</span> trees,{" "}
                <span className="tabular">{c.rounds}</span> rounds of bisection
              </div>
            </div>

            <div className="min-w-0">
              <div className="relative h-7 border-b border-rule">
                <div
                  className="absolute bottom-0 top-1.5 border-r-2 border-tag bg-tag-soft"
                  style={{ left: 0, width: `${pct}%` }}
                />
                <div
                  className="absolute bottom-0 top-0 w-px bg-rule-strong"
                  style={{ left: `${(TARGET / SCALE_MAX) * 100}%` }}
                  aria-hidden="true"
                />
                <span
                  className="tabular absolute -top-0.5 text-xs font-medium text-ink"
                  style={{ left: `calc(${pct}% + 8px)` }}
                >
                  {c.gas.toLocaleString()}
                </span>
              </div>
            </div>
          </div>
        );
      })}

      <div className="grid grid-cols-[auto_1fr] gap-x-6 border-t border-rule px-5 py-3 sm:px-7">
        <span className="w-28 sm:w-36" />
        <p className="text-[11px] leading-relaxed text-ink-faint">
          The vertical rule marks the{" "}
          <span className="tabular">{TARGET.toLocaleString()}</span> gas budget the protocol was designed
          against. The trace grows four thousandfold down this table; the cost to settle a dispute over it moves
          by a fifth.
        </p>
      </div>
    </div>
  );
}
