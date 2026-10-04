import { useEffect, useState } from "react";
import type { Contract } from "ethers";

import { CopyField } from "../components/CopyField";
import { CustodyChain, type CustodyStep } from "../components/CustodyChain";
import { ScaleValue } from "../components/ScaleValue";
import { Stamp } from "../components/Stamp";
import { getRoundStatus, getShapReport, type RoundStatus, type ShapReport } from "../lib/api";
import { formatTagNumber, shortAddress } from "../lib/format";
import {
  fetchBlockTimestampMs,
  fetchContributorInfo,
  fetchRegistryStatus,
  type ContributorInfo,
  type RegistryStatus,
} from "../lib/onchain";


interface TagDetailProps {
  roundId: number;
  address: string;
  contributorRegistry: Contract;
  onBack: () => void;
  onOpenMarket?: () => void;
}

const ZERO_HASH = "0x" + "0".repeat(64);

export function TagDetail({ roundId, address, contributorRegistry, onBack, onOpenMarket }: TagDetailProps) {
  const [contributorInfo, setContributorInfo] = useState<ContributorInfo | null>(null);
  const [registryStatus, setRegistryStatus] = useState<RegistryStatus | null>(null);
  const [round, setRound] = useState<RoundStatus | null>(null);
  const [roundMissing, setRoundMissing] = useState(false);
  const [shapReport, setShapReport] = useState<ShapReport | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [stakedAtMs, setStakedAtMs] = useState<number | undefined>(undefined);
  const refreshKey = 0;

  useEffect(() => {
    let cancelled = false;

    async function load() {
      setLoadError(null);
      setRoundMissing(false);

      // The oracle round is the source of truth for "does this round exist at
      // all" -- ContributorRegistry has no round concept of its own (a known
      // scope limit: one registration window per contract instance, see
      // PRODUCT.md), so a round the oracle has never heard of must not render
      // any custody chain, even a partial one built from unrelated on-chain
      // state. Without this gate, typing an arbitrary round number produced a
      // fully-stamped "closed" instrument for a round that never existed.
      const roundStatus = await getRoundStatus(roundId).catch((err) => {
        if (err instanceof Error && err.message.includes("not found")) return "missing" as const;
        throw err;
      });
      if (cancelled) return;
      if (roundStatus === "missing") {
        setRoundMissing(true);
        return;
      }
      setRound(roundStatus);

      try {
        const [info, status] = await Promise.all([
          fetchContributorInfo(contributorRegistry, roundId, address),
          fetchRegistryStatus(contributorRegistry, roundId),
        ]);
        if (cancelled) return;
        setContributorInfo(info);
        setRegistryStatus(status);
        fetchBlockTimestampMs(contributorRegistry, Number(info.registeredAtBlock))
          .then((ms) => !cancelled && setStakedAtMs(ms))
          .catch(() => {});

        if (roundStatus.shapley_computed) {
          getShapReport(roundId)
            .then((r) => !cancelled && setShapReport(r))
            .catch(() => {});
        }
      } catch (err) {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : "Could not read on-chain state");
      }
    }

    load();
    return () => {
      cancelled = true;
    };
  }, [roundId, address, contributorRegistry, refreshKey]);

  if (roundMissing) {
    return (
      <div>
        <button onClick={onBack} className="mb-6 text-xs font-medium text-ink-faint hover:text-ink">
          ← Register
        </button>
        <p className="border border-rule bg-ground-raised px-4 py-6 text-sm text-ink-soft">
          No record for round {roundId}: the oracle has no round with this number. Nothing has been committed or
          computed here, so there's no instrument to show.
        </p>
      </div>
    );
  }

  if (loadError) {
    return (
      <div>
        <button onClick={onBack} className="mb-6 text-xs font-medium text-ink-faint hover:text-ink">
          ← Register
        </button>
        <p className="border border-tag-ink/30 bg-tag-soft/50 px-4 py-6 text-sm text-tag-ink">
          Couldn't read this instrument's on-chain state: {loadError}
        </p>
      </div>
    );
  }

  if (!contributorInfo || !registryStatus || !round) {
    return <p className="text-sm text-ink-faint">Reading the instrument's custody chain…</p>;
  }

  const myIndex = round.contributor_addresses?.indexOf(address) ?? -1;
  const myShapley = myIndex >= 0 ? round.shapley_values?.[myIndex] : undefined;
  const shapleyScale = round.shapley_values?.length ? Math.max(...round.shapley_values, 0.01) : 0.01;

  // Shapley computation can only happen, in the real protocol, after
  // registration has closed and the seed has been revealed -- so if the
  // oracle says it ran, registration is effectively closed and the seed is
  // effectively revealed even if the on-chain reads haven't caught up (the
  // two are independent data sources; see the loader above). Deriving these
  // instead of reading the raw flags directly keeps the chain from asserting
  // "still open" beside "already computed" at once.
  const registrationClosed = !registryStatus.registrationOpen || round.shapley_computed;
  const seedRevealed = registryStatus.seed !== ZERO_HASH || round.shapley_computed;

  const steps: CustodyStep[] = [
    { key: "screened", label: "Screened", status: "done", detail: "Passed the leave-one-out marginal-contribution filter." },
    {
      key: "staked",
      label: "Staked & registered",
      status: "done",
      detail: `0.01 ETH staked, block #${contributorInfo.registeredAtBlock.toString()}.`,
      timestamp: stakedAtMs,
    },
    {
      key: "closed",
      label: registrationClosed ? "Registration closed" : "Registration window open",
      status: registrationClosed ? "done" : "active",
    },
    {
      key: "seed",
      label: seedRevealed ? "Seed revealed" : "Awaiting seed",
      status: seedRevealed ? "done" : registrationClosed ? "active" : "pending",
      detail: seedRevealed && registryStatus.seed !== ZERO_HASH ? shortAddress(registryStatus.seed) : undefined,
    },
    {
      key: "computed",
      label: round.shapley_computed ? "Shapley value computed" : "Computing",
      status: round.shapley_computed ? "done" : seedRevealed ? "active" : "pending",
    },
    {
      key: "recorded",
      label: round.reward_distribution_posted ? "Reward distribution recorded" : "Challenge window",
      status: round.reward_distribution_posted ? "done" : round.shapley_computed ? "active" : "pending",
      detail:
        !round.reward_distribution_posted && round.shapley_computed
          ? "Any party can dispute this valuation on-chain via the DisputeGame contract; initiating a dispute isn't available from this portal yet."
          : undefined,
    },
    {
      key: "claimed",
      label: round?.shares_locked ? "Share locked, earning" : "Reward",
      status: round?.shares_locked ? "done" : "pending",
      detail: round?.shares_locked
        ? "Accrues in the marketplace ledger as buyers purchase this round."
        : "Set once the round's split is locked.",
    },
  ];

  return (
    <div>
      <button onClick={onBack} className="mb-6 text-xs font-medium text-ink-faint hover:text-ink">
        ← Register
      </button>

      <div className="mb-6 flex items-start justify-between gap-4">
        <div>
          <div className="tabular text-lg font-semibold text-tag">{formatTagNumber(roundId)}</div>
          <p className="text-xs text-ink-faint">{shortAddress(address)}</p>
        </div>
        {round?.shares_locked && <Stamp label="LOCKED" tone="ok" />}
      </div>

      <div className="border border-rule bg-ground-raised p-6">
        <CustodyChain steps={steps} />
      </div>

      {myShapley !== undefined && (
        <div className="mt-6 border border-rule bg-ground-raised p-6">
          <ScaleValue label="Your Shapley score" value={myShapley} min={0} max={shapleyScale} />
        </div>
      )}

      {shapReport && (
        <div className="mt-6 border border-rule bg-ground-raised p-6">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-faint">
            Why the model scored this way
          </h3>
          <ul className="mt-3 flex flex-col gap-2">
            {shapReport.top_features.map((f) => (
              <li key={f.feature} className="flex items-center justify-between text-sm">
                <span className="text-ink">{f.feature}</span>
                <span className={`tabular ${f.direction === "positive" ? "text-ok" : "text-tag-ink"}`}>
                  {f.direction === "positive" ? "+" : "−"}
                  {f.mean_abs_shap.toFixed(4)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {round.shapley_computed && (
        <div className="mt-6 border border-rule bg-ground-raised p-6">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-faint">Verify this result</h3>
          <p className="mt-1 text-xs text-ink-soft">
            Independently reproducible: rerun committed-seed TMC-Shapley with this seed and compare against the
            roots below.
          </p>
          <div className="mt-3 divide-y divide-rule">
            {seedRevealed && registryStatus.seed !== ZERO_HASH && <CopyField label="Seed" value={registryStatus.seed} />}
            <CopyField label="Model root" value={round.model_root} />
            {round.eval_trace_root && <CopyField label="Eval trace root" value={round.eval_trace_root} />}
            {round.n_steps !== null && <CopyField label="Evaluation steps" value={String(round.n_steps)} />}
          </div>
        </div>
      )}

      {round?.shares_locked && (
        <div className="mt-6 flex flex-wrap items-center justify-between gap-4 border border-tag/30 bg-tag-soft/40 p-6">
          <div className="min-w-0">
            <p className="text-sm font-medium text-tag-ink">This round&rsquo;s split is locked</p>
            <p className="mt-0.5 text-xs leading-relaxed text-ink-soft">
              Earnings accrue in the marketplace ledger as buyers purchase access, across every round you hold a
              share of, and are claimed there in one place rather than per round.
            </p>
          </div>
          {onOpenMarket && (
            <button
              onClick={onOpenMarket}
              className="shrink-0 border border-tag bg-tag px-4 py-2 text-xs font-medium text-ground transition-opacity hover:opacity-90"
            >
              Open the marketplace
            </button>
          )}
        </div>
      )}


    </div>
  );
}
