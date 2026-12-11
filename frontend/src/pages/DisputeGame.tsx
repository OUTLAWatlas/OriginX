import { useCallback, useEffect, useState } from "react";
import { Contract, JsonRpcProvider, Wallet } from "ethers";

import { CopyField } from "../components/CopyField";
import { Stamp } from "../components/Stamp";
import { getRoundStatus, type PointSums, type RoundStatus } from "../lib/api";
import { ADDRESSES } from "../lib/contracts";
import modelRegistryAbi from "../contracts/ModelRegistry.abi.json";
import disputeGameAbi from "../contracts/DisputeGame.abi.json";
import {
  bisectTrace,
  bisectTrees,
  challengePoint,
  commitSums,
  fetchDispute,
  initiateDispute,
  isResolved,
  latestDisputeId,
  PROVIDER_DISPUTE,
  respondToDispute,
  revealStep,
  submitTreeProof,
  type DisputeState,
} from "../lib/dispute";

const DEV_RPC_URL = "http://127.0.0.1:8545";
// Hardhat's well-known local test accounts. A dispute needs two adversaries, so
// a single-wallet browser cannot play it alone; this demo holds both keys to
// show the mechanism. On a real network each side brings its own wallet.
const CHALLENGER_KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
// Account #0, the deployment's operator: the only address allowed to answer.
const ORACLE_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

// Which validation point the demo challenger picks. Any one works.
const POINT = 0;

interface Phase {
  key: string;
  label: string;
  detail: string;
}

const PHASES: Phase[] = [
    { key: "open", label: "Dispute opened", detail: "Challenger posts a bond against the round's evaluation trace." },
    { key: "respond", label: "Oracle responds", detail: "Oracle matches the bond. Letting the deadline pass forfeits the game." },
    { key: "l1", label: "Level 1: bisect the trace", detail: "Halve the contested interval until one evaluation step is isolated." },
    { key: "reveal", label: "Check the score", detail: "Oracle reveals that step's predictions; the chain recomputes its score from them." },
    { key: "point", label: "Pick a prediction", detail: "Challenger names a validation point whose prediction it doubts." },
    { key: "l2commit", label: "Oracle commits running totals", detail: "What that step's model totals after each tree, ending at the claimed prediction." },
    { key: "l2", label: "Level 2: bisect the trees", detail: "Halve again until exactly one tree is in dispute." },
    { key: "terminal", label: "Replay one tree on-chain", detail: "The chain executes that single traversal and compares." },
];

function phaseIndex(d: DisputeState | null): number {
  if (!d) return -1;
  switch (d.state) {
    case "awaiting_response":
      return 0;
    case "bisecting_trace":
      return 2;
    case "awaiting_reveal":
      return 3;
    case "awaiting_point":
      return 4;
    case "awaiting_partial_sums":
      return 5;
    case "bisecting_trees":
      return 6;
    case "awaiting_tree_proof":
      return 7;
    default:
      return 8;
  }
}

export function DisputeGamePage({ roundId }: { roundId: number }) {
  const [round, setRound] = useState<RoundStatus | null>(null);
  const [dispute, setDispute] = useState<DisputeState | null>(null);
  const [commitment, setCommitment] = useState<PointSums | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [validationOnChain, setValidationOnChain] = useState(false);

  const games = useCallback(() => {
    const provider = new JsonRpcProvider(DEV_RPC_URL, undefined, { cacheTimeout: -1 });
    return {
      asChallenger: new Contract(ADDRESSES.DisputeGame, disputeGameAbi, new Wallet(CHALLENGER_KEY, provider)),
      asOracle: new Contract(ADDRESSES.DisputeGame, disputeGameAbi, new Wallet(ORACLE_KEY, provider)),
    };
  }, []);

  const refresh = useCallback(async () => {
    try {
      const status = await getRoundStatus(roundId);
      setRound(status);
      const { asChallenger } = games();
      const id = await latestDisputeId(asChallenger);
      setDispute(id > 0 ? await fetchDispute(asChallenger, id) : null);

      // A dispute is scored against the validation set committed on-chain, so
      // without one it cannot even be opened. Better to say so up front.
      const registry = new Contract(ADDRESSES.ModelRegistry, modelRegistryAbi, asChallenger.runner);
      setValidationOnChain(BigInt(await registry.validationHash(roundId)) !== 0n);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not read dispute state");
    } finally {
      setLoading(false);
    }
  }, [roundId, games]);

  useEffect(() => {
    setLoading(true);
    refresh();
  }, [refresh]);

  async function step(label: string, fn: () => Promise<string>) {
    setBusy(label);
    setError(null);
    try {
      const note = await fn();
      setLog((l) => [...l, note]);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Transaction failed");
    } finally {
      setBusy(null);
    }
  }

  if (loading) return <p className="text-sm text-ink-faint">Reading dispute state…</p>;

  if (!round?.shapley_computed || !round.eval_trace_root || !round.n_steps) {
    return (
      <p className="border border-rule bg-ground-raised px-4 py-6 text-sm text-ink-soft">
        Round {roundId} has no computed evaluation trace yet, so there is nothing to dispute. Run the Shapley
        computation for this round first.
      </p>
    );
  }

  const phases = PHASES;
  const current = phaseIndex(dispute);
  const resolved = dispute && isResolved(dispute.state);

  return (
    <div className="flex flex-col gap-8">
      <div className="flex items-baseline justify-between">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-ink">Dispute</h2>
        <span className="tabular text-xs text-ink-faint">round {roundId}</span>
      </div>

      <div className="border border-custody/30 bg-custody-soft/50 px-4 py-3">
        <p className="text-xs leading-relaxed text-custody">
          A dispute has two adversaries, so a single wallet cannot play one. This page holds both local test keys
          and drives each side in turn, to show the mechanism. On a real network the challenger and the oracle each
          sign for themselves.
        </p>
      </div>

      {error && (
        <div className="border border-tag-ink/30 bg-tag-soft/50 px-4 py-3">
          <p className="text-sm text-tag-ink">{error}</p>
        </div>
      )}

      {!validationOnChain && (
        <div className="border border-tag-ink/30 bg-tag-soft/50 px-4 py-3">
          <p className="text-sm font-medium text-tag-ink">This round&rsquo;s validation set is not committed on-chain</p>
          <p className="mt-1 text-xs leading-relaxed text-ink-soft">
            A disputed score is recomputed against it, so no dispute can open without it. Run{" "}
            <span className="tabular">ROUND_ID={roundId} npx hardhat run scripts/commit-model.js</span> first.
          </p>
        </div>
      )}

      <section className="border border-rule bg-ground-raised p-6">
        <h3 className="text-sm font-semibold text-ink">What is being disputed</h3>
        <div className="mt-3">
          <CopyField label="Evaluation trace root" value={round.eval_trace_root} />
          <CopyField label="Trace steps" value={String(round.n_steps)} />
        </div>
      </section>

      {/* The bisection, as a custody-style chain of phases. */}
      <section className="border border-rule bg-ground-raised p-6">
        <h3 className="mb-4 text-sm font-semibold text-ink">The two-level bisection</h3>
        <ol className="flex flex-col">
          {phases.map((p, i) => {
            const done = current > i || Boolean(resolved);
            const active = current === i && !resolved;
            return (
              <li key={p.key} className="flex gap-4">
                <div className="flex flex-col items-center">
                  <span
                    className={
                      "mt-1 h-2.5 w-2.5 shrink-0 rounded-full border-2 " +
                      (done ? "border-tag bg-tag" : active ? "border-custody bg-ground-raised animate-pulse" : "border-rule-strong bg-ground-raised")
                    }
                  />
                  {i < phases.length - 1 && <span className="w-px flex-1 bg-rule" />}
                </div>
                <div className={"flex-1 " + (i < phases.length - 1 ? "pb-5" : "")}>
                  <div className="flex items-baseline justify-between gap-3">
                    <span className={"text-sm font-medium " + (done || active ? "text-ink" : "text-ink-faint")}>
                      {p.label}
                    </span>
                    {active && dispute && p.key === "l1" && (
                      <span className="tabular shrink-0 text-xs text-custody">
                        [{dispute.l1Lo}, {dispute.l1Hi})
                      </span>
                    )}
                    {active && dispute && p.key === "l2" && (
                      <span className="tabular shrink-0 text-xs text-custody">
                        [{dispute.l2Lo}, {dispute.l2Hi})
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-xs leading-snug text-ink-soft">{p.detail}</p>
                </div>
              </li>
            );
          })}
        </ol>
      </section>

      {/* Whatever the next legal move is, and only that. */}
      <section className="border border-rule bg-ground-raised p-6">
        <h3 className="text-sm font-semibold text-ink">Next move</h3>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          {!dispute || resolved ? (
            <button
              disabled={busy !== null}
              onClick={() =>
                step("opening", async () => {
                  const { asChallenger } = games();
                  const id = await initiateDispute(asChallenger, roundId, round.eval_trace_root!, round.n_steps!, PROVIDER_DISPUTE);
                  return `Dispute #${id} opened over ${round.n_steps} trace steps.`;
                })
              }
              className="border border-tag bg-tag px-4 py-2 text-sm font-medium text-ground transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              {busy ? "Working…" : resolved ? "Open another dispute" : "Open a dispute"}
            </button>
          ) : dispute.state === "awaiting_response" ? (
            <button
              disabled={busy !== null}
              onClick={() =>
                step("responding", async () => {
                  await respondToDispute(games().asOracle, dispute.id);
                  return "Oracle matched the bond.";
                })
              }
              className="border border-ink px-4 py-2 text-sm font-medium text-ink transition-colors hover:bg-ink hover:text-ground disabled:opacity-50"
            >
              {busy ? "Working…" : "Respond as oracle"}
            </button>
          ) : dispute.state === "bisecting_trace" ? (
            <button
              disabled={busy !== null}
              onClick={() =>
                step("bisecting", async () => {
                  const mid = Math.floor((dispute.l1Lo + dispute.l1Hi) / 2);
                  await bisectTrace(games().asChallenger, roundId, dispute, true);
                  return `Level 1: contested the left half at step ${mid}.`;
                })
              }
              className="border border-ink px-4 py-2 text-sm font-medium text-ink transition-colors hover:bg-ink hover:text-ground disabled:opacity-50"
            >
              {busy ? "Working…" : `Bisect trace [${dispute.l1Lo}, ${dispute.l1Hi})`}
            </button>
          ) : dispute.state === "awaiting_reveal" ? (
            <button
              disabled={busy !== null}
              onClick={() =>
                step("revealing", async () => {
                  const score = await revealStep(games().asOracle, roundId, dispute);
                  return `Oracle revealed step ${dispute.l1Lo}: score ${(score / 1e6).toFixed(4)}.`;
                })
              }
              className="border border-ink px-4 py-2 text-sm font-medium text-ink transition-colors hover:bg-ink hover:text-ground disabled:opacity-50"
            >
              {busy ? "Working…" : "Reveal the step"}
            </button>
          ) : dispute.state === "awaiting_point" ? (
            <button
              disabled={busy !== null}
              onClick={() =>
                step("challenging", async () => {
                  await challengePoint(games().asChallenger, roundId, dispute, POINT);
                  return `The score matched. Challenger now disputes the prediction for point ${POINT}.`;
                })
              }
              className="border border-ink px-4 py-2 text-sm font-medium text-ink transition-colors hover:bg-ink hover:text-ground disabled:opacity-50"
            >
              {busy ? "Working…" : "Challenge a prediction"}
            </button>
          ) : dispute.state === "awaiting_partial_sums" ? (
            <>
              {[true, false].map((honest) => (
                <button
                  key={String(honest)}
                  disabled={busy !== null}
                  onClick={() =>
                    step("committing", async () => {
                      const c = await commitSums(games().asOracle, roundId, dispute, POINT, honest);
                      setCommitment(c);
                      return `Oracle committed ${c.partial_sums.length} running totals${honest ? "" : ", one of them FALSE"}.`;
                    })
                  }
                  className={
                    honest
                      ? "border border-ink px-4 py-2 text-sm font-medium text-ink transition-colors hover:bg-ink hover:text-ground disabled:opacity-50"
                      : "border border-tag bg-tag px-4 py-2 text-sm font-medium text-ground transition-opacity hover:opacity-90 disabled:opacity-50"
                  }
                >
                  {busy ? "Working…" : honest ? "Commit honest totals" : "Commit a lie instead"}
                </button>
              ))}
            </>
          ) : dispute.state === "bisecting_trees" ? (
            <button
              disabled={busy !== null || !commitment}
              onClick={() =>
                step("bisecting", async () => {
                  const mid = Math.floor((dispute.l2Lo + dispute.l2Hi) / 2);
                  await bisectTrees(games().asChallenger, commitment!, dispute, true);
                  return `Level 2: contested the left half at tree ${mid}.`;
                })
              }
              className="border border-ink px-4 py-2 text-sm font-medium text-ink transition-colors hover:bg-ink hover:text-ground disabled:opacity-50"
            >
              {busy ? "Working…" : `Bisect trees [${dispute.l2Lo}, ${dispute.l2Hi})`}
            </button>
          ) : (
            <button
              disabled={busy !== null || !commitment}
              onClick={() =>
                step("proving", async () => {
                  await submitTreeProof(games().asOracle, roundId, dispute, commitment!);
                  return `Oracle proved its committed totals for tree ${dispute.isolatedTreeIdx}.`;
                })
              }
              className="border border-ink px-4 py-2 text-sm font-medium text-ink transition-colors hover:bg-ink hover:text-ground disabled:opacity-50"
            >
              {busy ? "Working…" : "Replay the tree on-chain"}
            </button>
          )}
        </div>
        {dispute && !resolved && (
          <button
            disabled={busy !== null}
            onClick={() =>
              step("opening", async () => {
                const { asChallenger } = games();
                const id = await initiateDispute(asChallenger, roundId, round.eval_trace_root!, round.n_steps!, PROVIDER_DISPUTE);
                setCommitment(null);
                return `Dispute #${id} opened over ${round.n_steps} trace steps.`;
              })
            }
            className="mt-3 block text-xs font-medium text-ink underline underline-offset-2 disabled:opacity-50"
          >
            Abandon this one and open a fresh dispute
          </button>
        )}

        {dispute?.state === "awaiting_tree_proof" && (
          <p className="mt-3 text-xs leading-relaxed text-ink-soft">
            Tree {dispute.isolatedTreeIdx} is isolated. The chain will replay it and compare against what the
            oracle committed, so a lie is caught by execution, not by trust.
          </p>
        )}
      </section>

      {resolved && dispute && (
        <section className="flex items-center gap-5 border border-rule bg-ground-raised p-6">
          <Stamp
            label={dispute.state === "challenger_wins" ? "CAUGHT" : "VERIFIED"}
            tone={dispute.state === "challenger_wins" ? "tag" : "ok"}
            size={52}
          />
          <div>
            <p className="text-sm font-medium text-ink">
              {dispute.state === "challenger_wins"
                ? "Challenger wins: the chain contradicted the oracle."
                : "Oracle wins: what it committed checked out."}
            </p>
            <p className="mt-0.5 text-xs text-ink-soft">
              Resolved on-chain without retraining anything. Retraining is the one check left to do off-chain.
            </p>
          </div>
        </section>
      )}

      {log.length > 0 && (
        <section className="border border-rule bg-ground-raised p-6">
          <h3 className="mb-3 text-sm font-semibold text-ink">Transcript</h3>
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
