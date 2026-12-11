import { useCallback, useEffect, useMemo, useState } from "react";
import { Contract, type Signer } from "ethers";

import { CopyField } from "../components/CopyField";
import {
  getPendingAdmissions,
  getRoundStatus,
  lockShares,
  seedDemoRound,
  type PendingAdmission,
  type RoundStatus,
} from "../lib/api";
import { ADDRESSES } from "../lib/contracts";
import contributorRegistryAbi from "../contracts/ContributorRegistry.abi.json";
import modelRegistryAbi from "../contracts/ModelRegistry.abi.json";
import modelMarketplaceAbi from "../contracts/ModelMarketplace.abi.json";
import { ORACLE_URL } from "../lib/env";
import { signOperatorAction } from "../lib/sign";

type RoundPhase = "none" | "open" | "closed";

interface ChainState {
  phase: RoundPhase;
  contributors: number;
  seed: string;
  modelCommitted: boolean;
  validationCommitted: boolean;
  totalsCommitted: boolean;
  pendingAdmissions: PendingAdmission[];
  sharesPosted: boolean;
  proposedRoot: string;
  /** Seconds left before the published result may lock. */
  windowLeft: number;
  /** Blocks still to be mined before the seed block exists. */
  blocksUntilSeed: number;
}

const ZERO = "0x0000000000000000000000000000000000000000000000000000000000000000";

interface OperatorConsoleProps {
  roundId: number;
  signer: Signer;
  address: string;
  onRoundIdChange: (roundId: number) => void;
}

export function OperatorConsole({ roundId, signer, address, onRoundIdChange }: OperatorConsoleProps) {
  return (
    <OperatorConsoleWithSigner
      roundId={roundId}
      signer={signer}
      address={address}
      onRoundIdChange={onRoundIdChange}
    />
  );
}

/** Explains why a static production bundle deliberately holds no dispute key. */
export function NoKey({ what, does, variable }: { what: string; does: string; variable: string }) {
  return (
    <div className="border border-rule bg-ground-raised px-6 py-8">
      <p className="text-sm text-ink">This build holds no {what} key.</p>
      <p className="mt-2 text-xs leading-relaxed text-ink-soft">
        This action needs {variable}. Never add a private key to a public frontend build. To {does}, run the portal
        locally against a disposable test chain and test-only keys.
      </p>
    </div>
  );
}

function OperatorConsoleWithSigner({ roundId, signer, address, onRoundIdChange }: OperatorConsoleProps) {
  const [chainState, setChainState] = useState<ChainState | null>(null);
  const [round, setRound] = useState<RoundStatus | null>(null);
  const [roundMissing, setRoundMissing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [loadedRoundId, setLoadedRoundId] = useState<number | null>(null);

  const contracts = useMemo(() => {
    const operator = signer;
    return {
      operator,
      registry: new Contract(ADDRESSES.ContributorRegistry, contributorRegistryAbi, operator),
      models: new Contract(ADDRESSES.ModelRegistry, modelRegistryAbi, operator),
      marketplace: new Contract(ADDRESSES.ModelMarketplace, modelMarketplaceAbi, operator),
    };
  }, [signer]);

  const isOperator = address.toLowerCase() === ADDRESSES.operator.toLowerCase();

  const refresh = useCallback(async () => {
    try {
      const { registry, models, marketplace } = contracts;
      const provider = contracts.operator.provider;
      if (!provider) throw new Error("Connected wallet has no network provider");
      const [
        exists,
        open,
        seed,
        count,
        modelCommitted,
        sharesPosted,
        revealBlock,
        head,
        proposedRoot,
        proposedAt,
        window,
        latest,
        validationHash,
        totalsCount,
      ] = await Promise.all([
        registry.roundExists(roundId) as Promise<boolean>,
        registry.registrationOpen(roundId) as Promise<boolean>,
        registry.seed(roundId) as Promise<string>,
        registry.contributorCount(roundId) as Promise<bigint>,
        models.isCommitted(roundId) as Promise<boolean>,
        marketplace.roundLocked(roundId) as Promise<boolean>,
        registry.seedRevealBlock(roundId) as Promise<bigint>,
        provider.getBlockNumber(),
        marketplace.proposedRoot(roundId) as Promise<string>,
        marketplace.proposedAt(roundId) as Promise<bigint>,
        marketplace.CHALLENGE_WINDOW() as Promise<bigint>,
        provider.getBlock("latest"),
        models.validationHash(roundId) as Promise<string>,
        models.totalsCount(roundId) as Promise<bigint>,
      ]);

      const status = await getRoundStatus(roundId).catch((err) => {
        if (err instanceof Error && err.message.includes("not found")) return null;
        throw err;
      });
      const pendingAdmissions = status ? (await getPendingAdmissions(roundId)).pending : [];

      setChainState({
        phase: !exists ? "none" : open ? "open" : "closed",
        contributors: Number(count),
        seed,
        modelCommitted,
        validationCommitted: validationHash !== ZERO,
        totalsCommitted: totalsCount > 0n,
        pendingAdmissions,
        sharesPosted,
        proposedRoot,
        windowLeft: Math.max(0, Number(proposedAt + window) - latest!.timestamp),
        // The block after registration closes must exist before revealSeed can run.
        blocksUntilSeed: Math.max(0, Number(revealBlock) + 1 - Number(head)),
      });

      setRoundMissing(status === null);
      setRound(status);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not read operator state");
    } finally {
      setLoadedRoundId(roundId);
    }
  }, [roundId, contracts]);

  useEffect(() => {
    void refresh();
    const interval = window.setInterval(() => void refresh(), 15_000);
    return () => window.clearInterval(interval);
  }, [refresh]);

  async function act(label: string, fn: () => Promise<string>) {
    if (!isOperator) {
      setError("Connect the deployment's operator wallet to perform this action.");
      return;
    }
    setBusy(label);
    setError(null);
    try {
      const note = await fn();
      setLog((l) => [...l, note]);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Action failed");
    } finally {
      setBusy(null);
    }
  }

  async function seedDemo() {
    if (!isOperator) {
      setError("Connect the deployment's operator wallet to seed the demo round.");
      return;
    }
    setBusy("seed-demo");
    setError(null);
    try {
      const signature = await signOperatorAction(contracts.operator, "seed-demo-round", roundId);
      const seeded = await seedDemoRound(roundId, signature);
      onRoundIdChange(seeded.round_id);
      setLog((l) => [
        ...l,
        `Seeded synthetic round ${seeded.round_id}: ${seeded.n_trees} trees and ${seeded.validation_points} validation rows.`,
      ]);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not seed the synthetic demo round");
    } finally {
      setBusy(null);
    }
  }

  if (loadedRoundId !== roundId) return <p className="text-sm text-ink-faint">Reading operator state…</p>;
  if (!chainState) {
    return (
      <div className="border border-tag-ink/30 bg-tag-soft/50 px-4 py-3">
        <p className="text-sm text-tag-ink">{error ?? "Could not read operator state."}</p>
        <button
          onClick={() => {
            setError(null);
            void refresh();
          }}
          className="mt-2 text-xs font-medium text-ink underline underline-offset-2"
        >
          Try again
        </button>
      </div>
    );
  }

  const cs = chainState;
  const seedRevealed = cs.seed !== ZERO;

  const steps: { key: string; label: string; done: boolean; detail: string; action?: () => Promise<string>; cta?: string }[] = [
    {
      key: "open",
      label: "Open the round",
      done: cs.phase !== "none",
      detail: "Registration cannot happen, and the chain cannot tell this round from one that never existed, until it is opened.",
      cta: "Open round",
      action: async () => {
        await (await contracts.registry.openRound(roundId)).wait();
        return `Round ${roundId} opened for registration.`;
      },
    },
    {
      key: "model",
      label: "Commit the model on-chain",
      done: cs.modelCommitted,
      detail: roundMissing
        ? "The oracle has no model for this round yet. Training happens off-chain; commit one with the oracle first."
        : "Publishes the oracle's model root so a dispute can bisect this round's trees.",
      cta: "Commit model",
      action: async () => {
        if (!round) throw new Error("the oracle has no model for this round yet");
        await (await contracts.models.commitModel(roundId, round.model_root, round.n_trees, 6)).wait();
        return `Committed ${round.n_trees}-tree model for round ${roundId}.`;
      },
    },
    {
      key: "admit",
      label: "Admit the screened contributors",
      done: cs.phase !== "open" || (cs.contributors > 0 && cs.pendingAdmissions.length === 0),
      detail:
        cs.pendingAdmissions.length > 0
          ? `${cs.pendingAdmissions.length} staked contributor${cs.pendingAdmissions.length === 1 ? "" : "s"} waiting. The chain enforces the quality bar and records the score; it cannot recompute it.`
          : cs.contributors === 0
            ? "No contributors yet. Open Register and submit the synthetic sample CSV, then return here."
            : "Admission order is the order the trace and the payout split count contributors in.",
      cta: `Admit ${cs.pendingAdmissions.length}`,
      action:
        cs.pendingAdmissions.length === 0
          ? undefined
          : async () => {
              for (const a of cs.pendingAdmissions) {
                await (
                  await contracts.registry.admitContributor(roundId, a.address, a.score, a.admission_trace_root)
                ).wait();
              }
              return `Admitted ${cs.pendingAdmissions.length} contributor(s).`;
            },
    },
    {
      key: "close",
      label: "Close registration",
      done: cs.phase === "closed",
      detail: `${cs.contributors} contributor${cs.contributors === 1 ? "" : "s"} registered. Closing fixes the set before the seed is known.`,
      cta: "Close registration",
      action: async () => {
        await (await contracts.registry.closeRegistration(roundId)).wait();
        return `Registration closed with ${cs.contributors} contributors.`;
      },
    },
    {
      key: "seed",
      label: "Reveal the seed",
      done: seedRevealed,
      detail:
        !seedRevealed && cs.phase === "closed" && cs.blocksUntilSeed > 0
          ? `Waiting on ${cs.blocksUntilSeed} more block${cs.blocksUntilSeed === 1 ? "" : "s"}. The seed comes from a block mined after closing, so it cannot exist yet. This public testnet mines its own blocks.`
          : "Derived from a block mined after closing, so nobody could tailor a submission to it.",
      cta: "Reveal seed",
      action:
        cs.blocksUntilSeed > 0
          ? undefined
          : async () => {
              await (await contracts.registry.revealSeed(roundId)).wait();
              return `Seed revealed for round ${roundId}.`;
            },
    },
    {
      key: "validation",
      label: "Commit the validation set",
      done: cs.validationCommitted,
      detail: "Disputed scores are recomputed on-chain against it, so it has to be fixed there first.",
      cta: "Commit validation set",
      action: async () => {
        if (!round?.validation_hash) throw new Error("the oracle has no validation set for this round yet");
        await (await contracts.models.commitValidationSet(roundId, round.validation_hash)).wait();
        return `Committed round ${roundId}'s validation set.`;
      },
    },
    {
      key: "shapley",
      label: "Run the valuation",
      done: Boolean(round?.shapley_computed),
      detail: "Values every contribution the round carries, using the committed seed.",
      cta: "Run Shapley",
      action: async () => {
        const signature = await signOperatorAction(contracts.operator, "run-shapley", roundId);
        const res = await fetch(`${ORACLE_URL}/oracle/rounds/${roundId}/run-shapley`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            seed_hex: cs.seed,
            use_registered_set: true,
            k_rounds: 100, // over the precision gate's floor of 92
            operator_signature: signature,
          }),
        });
        const body = await res.json();
        if (!res.ok) throw new Error(body.detail ?? "run-shapley failed");
        return `Valued ${body.shapley_values.length} contributions over ${body.n_steps} trace steps.`;
      },
    },
    {
      key: "totals",
      label: "Commit the payout totals",
      done: cs.totalsCommitted,
      detail:
        "Each contributor's summed marginal contribution. The split is derived from these on-chain, so the operator never names it -- and any one of them can be disputed.",
      cta: "Commit totals",
      action: async () => {
        if (!round?.marginal_totals) throw new Error("run the valuation first");
        await (await contracts.models.commitTotals(roundId, round.marginal_totals)).wait();
        return `Committed ${round.marginal_totals.length} payout totals.`;
      },
    },
    {
      key: "propose",
      label: "Publish the result",
      done: cs.sharesPosted || (cs.proposedRoot !== ZERO && cs.proposedRoot === round?.eval_trace_root),
      detail: "Starts the two-day window in which anyone can dispute it.",
      cta: "Publish result",
      action: async () => {
        if (!round?.eval_trace_root) throw new Error("run the valuation first");
        await (await contracts.marketplace.proposeResult(roundId, round.eval_trace_root)).wait();
        return `Published round ${roundId}'s result. The challenge window is open.`;
      },
    },
    {
      key: "lock",
      label: "Lock and post the split",
      done: cs.sharesPosted,
      detail:
        cs.windowLeft > 0
          ? `Challenge window open for about ${Math.ceil(cs.windowLeft / 3600)} more hours. The public testnet window cannot be skipped.`
          : "Permanent. Refused if the round is disputed or was computed too imprecisely to mean anything.",
      cta: "Lock and post",
      action:
        cs.windowLeft > 0
          ? undefined
          : async () => {
              // lock-shares still gates on the oracle's own checks (disputes lost,
              // precision), but the numbers posted are the chain's: postShares derives
              // the split from the committed totals.
              const signature = await signOperatorAction(contracts.operator, "lock-shares", roundId);
              const locked = await lockShares(roundId, signature);
              await (await contracts.marketplace.postShares(roundId, round!.eval_trace_root)).wait();
              return `Locked the split for ${locked.contributors.length} contributors (gap ~${locked.estimated_bps_gap} bps at K=${locked.k_rounds}).`;
            },
    },
  ];

  const nextIndex = steps.findIndex((s) => !s.done);

  return (
    <div className="flex flex-col gap-8">
      <div className="flex items-baseline justify-between">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-ink">Operator</h2>
        <span className="tabular text-xs text-ink-faint">round {roundId}</span>
      </div>

      <div className="border border-custody/30 bg-custody-soft/50 px-4 py-3">
        <p className="text-xs leading-relaxed text-custody">
          Operator actions are signed by the connected MetaMask wallet. The synthetic demo creates only test data;
          do not upload sensitive datasets.
        </p>
      </div>

      {!isOperator && (
        <div className="border border-tag-ink/30 bg-tag-soft/50 px-4 py-3">
          <p className="text-sm text-tag-ink">
            Connected wallet {address} is not the deployment operator. Reconnect {ADDRESSES.operator} to drive this round.
          </p>
        </div>
      )}

      {error && (
        <div className="border border-tag-ink/30 bg-tag-soft/50 px-4 py-3">
          <p className="text-sm text-tag-ink">{error}</p>
        </div>
      )}

      {roundMissing && cs.phase === "none" && (
        <section className="border border-rule bg-ground-raised p-6">
          <h3 className="text-sm font-semibold text-ink">Prepare a synthetic demo round</h3>
          <p className="mt-1 text-xs leading-relaxed text-ink-soft">
            This signs a request to create a small synthetic model and validation set in the Oracle. It does not upload
            a dataset or send a blockchain transaction.
          </p>
          <button
            disabled={busy !== null || !isOperator}
            onClick={() => void seedDemo()}
            className="mt-4 border border-tag bg-tag px-3 py-1.5 text-xs font-medium text-ground transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {busy === "seed-demo" ? "Preparing…" : "Prepare demo round"}
          </button>
        </section>
      )}

      <section className="border border-rule bg-ground-raised p-6">
        <ol className="flex flex-col">
          {steps.map((s, i) => {
            const isNext = i === nextIndex;
            return (
              <li key={s.key} className="flex gap-4">
                <div className="flex flex-col items-center">
                  <span
                    className={
                      "mt-1 h-2.5 w-2.5 shrink-0 rounded-full border-2 " +
                      (s.done
                        ? "border-tag bg-tag"
                        : isNext
                          ? "border-custody bg-ground-raised animate-pulse"
                          : "border-rule-strong bg-ground-raised")
                    }
                  />
                  {i < steps.length - 1 && <span className="w-px flex-1 bg-rule" />}
                </div>
                <div className={"flex-1 " + (i < steps.length - 1 ? "pb-6" : "")}>
                  <div className="flex flex-wrap items-baseline justify-between gap-3">
                    <span className={"text-sm font-medium " + (s.done || isNext ? "text-ink" : "text-ink-faint")}>
                      {s.label}
                    </span>
                    {isNext && s.action && (
                      <button
                        disabled={busy !== null || !isOperator}
                        onClick={() => act(s.key, s.action!)}
                        className="shrink-0 border border-tag bg-tag px-3 py-1.5 text-xs font-medium text-ground transition-opacity hover:opacity-90 disabled:opacity-50"
                      >
                        {busy === s.key ? "Working…" : s.cta}
                      </button>
                    )}
                  </div>
                  <p className="mt-0.5 text-xs leading-snug text-ink-soft">{s.detail}</p>
                </div>
              </li>
            );
          })}
        </ol>
      </section>

      <section className="border border-rule bg-ground-raised p-6">
        <h3 className="mb-2 text-sm font-semibold text-ink">Round state</h3>
        <CopyField label="Registration" value={cs.phase} />
        <CopyField label="Contributors" value={String(cs.contributors)} />
        <CopyField label="Seed" value={seedRevealed ? cs.seed : "not revealed"} />
        {round?.eval_trace_root && <CopyField label="Evaluation trace root" value={round.eval_trace_root} />}
        <CopyField label="Operator" value={address} />
      </section>

      {log.length > 0 && (
        <section className="border border-rule bg-ground-raised p-6">
          <h3 className="mb-3 text-sm font-semibold text-ink">Actions taken</h3>
          <ol className="flex flex-col gap-1.5">
            {log.map((line, i) => (
              <li key={i} className="flex gap-3 text-xs">
                <span className="tabular shrink-0 text-ink-faint">{String(i + 1).padStart(2, "0")}</span>
                <span className="text-ink-soft">{line}</span>
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}
