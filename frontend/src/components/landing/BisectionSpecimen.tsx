import { useEffect, useRef, useState } from "react";

import { Stamp } from "../Stamp";

/**
 * The page's one authored moment: the dispute game, run at the real scale.
 *
 * Every number here is measured, not illustrative. 36,864 trace steps is the
 * largest case in oracle/eval/results/gas_benchmark.json; the contract's own
 * midpoint rule (mid = floor((lo + hi) / 2), challenger contests the left
 * half) narrows that to a single step in exactly 15 rounds, which is the
 * l1_rounds that benchmark records; and 111,646 is the gas the terminal
 * on-chain traversal actually cost in that case.
 */
const TOTAL_STEPS = 36_864;
const TERMINAL_GAS = 111_646;

/** Interval after each bisection, by the rule the contract enforces. */
function intervals(): { lo: number; hi: number }[] {
  const out = [{ lo: 0, hi: TOTAL_STEPS }];
  let { lo, hi } = out[0];
  while (hi - lo > 1) {
    hi = Math.floor((lo + hi) / 2);
    out.push({ lo, hi });
  }
  return out;
}

const ROUNDS = intervals();
const LAST = ROUNDS.length - 1;
const TICKS = 96;

export function BisectionSpecimen() {
  const [round, setRound] = useState(0);
  const [running, setRunning] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (!running) return;
    if (round >= LAST) {
      setRunning(false);
      return;
    }
    // Slower at the start, where each halving is legible, then quicker as the
    // interval collapses: the pace itself carries the exponential.
    const delay = Math.max(170, 520 - round * 26);
    timer.current = window.setTimeout(() => setRound((r) => r + 1), delay);
    return () => window.clearTimeout(timer.current);
  }, [running, round]);

  function start() {
    window.clearTimeout(timer.current);
    if (round >= LAST) {
      setRound(0);
      // Let the strip return to full width before collapsing it again.
      window.setTimeout(() => setRunning(true), 60);
      return;
    }
    setRunning(true);
  }

  const { lo, hi } = ROUNDS[round];
  const width = ((hi - lo) / TOTAL_STEPS) * 100;
  const left = (lo / TOTAL_STEPS) * 100;
  const settled = round >= LAST;
  const reduced =
    typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const ease = reduced ? "none" : "transform 300ms cubic-bezier(0.16, 1, 0.3, 1)";

  return (
    <div className="border border-rule bg-ground-raised">
      <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4 border-b border-rule px-5 py-4 sm:px-7">
        <div>
          <h3 className="text-base font-semibold text-ink">The oracle has claimed 36,864 values.</h3>
          <p className="mt-1 max-w-lg text-sm leading-relaxed text-ink-soft">
            Suppose one is wrong. Challenge it, and each round halves what is still in dispute until a single
            step is left for the chain to execute.
          </p>
        </div>
        <button
          onClick={start}
          disabled={running}
          className="shrink-0 border border-tag bg-tag px-4 py-2 text-sm font-medium text-ground transition-opacity hover:opacity-90 disabled:opacity-45"
        >
          {running ? "Bisecting" : settled ? "Run it again" : "Challenge the result"}
        </button>
      </div>

      <div className="px-5 py-7 sm:px-7">
        {/* The whole trace, with the contested interval drawn inside it. */}
        <div className="relative h-20 w-full overflow-hidden border border-rule bg-ground">
          <div className="absolute inset-0 flex items-stretch justify-between px-px" aria-hidden="true">
            {Array.from({ length: TICKS }, (_, i) => (
              <span
                key={i}
                className="w-px bg-rule"
                style={{ height: i % 12 === 0 ? "100%" : i % 4 === 0 ? "42%" : "22%", alignSelf: "flex-end" }}
              />
            ))}
          </div>
          {/* The fill scales and the two edges slide, so the collapse runs on
              transforms alone. Each edge rides a full-width track, because a
              percentage translate resolves against the element's own width. */}
          <div
            className="absolute inset-y-0 left-0 w-full origin-left bg-tag-soft"
            style={{ transform: `translateX(${left}%) scaleX(${width / 100})`, transition: ease }}
          />
          <div className="absolute inset-y-0 left-0 w-full" style={{ transform: `translateX(${left}%)`, transition: ease }}>
            <div className="absolute inset-y-0 left-0 w-0.5 bg-tag" />
          </div>
          <div
            className="absolute inset-y-0 left-0 w-full"
            style={{ transform: `translateX(${left + width}%)`, transition: ease }}
          >
            <div className="absolute inset-y-0 left-0 w-0.5 -translate-x-full bg-tag" />
          </div>
          {settled && (
            <div className="absolute inset-y-0 right-4 flex items-center">
              <Stamp label="Caught" size={54} />
            </div>
          )}
        </div>

        <div className="mt-2 flex justify-between text-[10px] tabular text-ink-faint">
          <span>step 0</span>
          <span>step 36,864</span>
        </div>

        <dl className="mt-7 grid grid-cols-2 gap-x-8 gap-y-5 sm:grid-cols-4" aria-live="polite">
          <Readout label="Round" value={`${round} / ${LAST}`} />
          <Readout label="Steps in dispute" value={(hi - lo).toLocaleString()} />
          <Readout label="Contested interval" value={`[${lo.toLocaleString()}, ${hi.toLocaleString()})`} />
          <Readout
            label="On-chain gas"
            value={settled ? TERMINAL_GAS.toLocaleString() : "0"}
            tone={settled ? "tag" : "faint"}
          />
        </dl>

        <p className="mt-7 max-w-2xl border-t border-rule pt-5 text-sm leading-relaxed text-ink-soft">
          {settled ? (
            <>
              Fifteen rounds reduced the whole computation to step {lo.toLocaleString()}. The chain replayed that
              one decision tree, compared it against what the oracle committed, and settled the dispute for{" "}
              <span className="tabular font-medium text-ink">{TERMINAL_GAS.toLocaleString()}</span> gas. Nothing
              was retrained and nothing was taken on trust.
            </>
          ) : (
            <>
              The chain stays idle while the two parties narrow the claim between them. It is asked to execute
              exactly once, at the end, on the single step they could not agree on.
            </>
          )}
        </p>
      </div>
    </div>
  );
}

function Readout({ label, value, tone = "ink" }: { label: string; value: string; tone?: "ink" | "tag" | "faint" }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] font-medium uppercase tracking-wider text-ink-faint">{label}</dt>
      <dd
        className={`tabular mt-1 truncate text-[15px] font-medium ${
          tone === "tag" ? "text-tag" : tone === "faint" ? "text-ink-faint" : "text-ink"
        }`}
      >
        {value}
      </dd>
    </div>
  );
}
