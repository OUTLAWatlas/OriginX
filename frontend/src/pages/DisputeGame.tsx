import { useCallback, useEffect, useState } from "react";
import { Contract, JsonRpcProvider, Wallet } from "ethers";

import { CopyField } from "../components/CopyField";
import { Stamp } from "../components/Stamp";
import { getRoundStatus, type PartialSumCommitment, type RoundStatus } from "../lib/api";
import { ADDRESSES } from "../lib/contracts";
import modelRegistryAbi from "../contracts/ModelRegistry.abi.json";
import disputeGameAbi from "../contracts/DisputeGame.abi.json";
import {
  bisectTrace,
  bisectTrees,
  commitTreeOutputs,
  fetchDispute,
  initiateDispute,
  isResolved,
  latestDisputeId,
  PROVIDER_DISPUTE,
  respondToDispute,
  submitTreeProof,
  type DisputeState,
} from "../lib/dispute";

const DEV_RPC_URL = "http://127.0.0.1:8545";
// Hardhat's well-known local test accounts. A dispute needs two adversaries, so
// a single-wallet browser cannot play it alone; this demo holds both keys to
// show the mechanism. On a real network each side brings its own wallet.
const CHALLENGER_KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
const ORACLE_KEY = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a";

// Any point works for the demo: the dispute is about whether the oracle's
// claimed traversal of one tree matches what the chain computes, not about
// which point was chosen.
const VALIDATION_POINT = [0.5, -0.25];

interface Phase {
  key: string;
  label: string;
  detail: string;
}

const PHASES: Phase[] = [
    { key: "open", label: "Dispute opened", detail: "Challenger posts a bond against the round's evaluation trace." },
    { key: "respond", label: "Oracle responds", detail: "Oracle matches the bond. Letting the deadline pass forfeits the game." },
    { key: "l1", label: "Level 1: bisect the trace", detail: "Halve the contested interval until one evaluation step is isolated." },
    { key: "l2commit", label: "Oracle commits per-tree outputs", detail: "For the isolated step, the oracle commits what each tree returned." },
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
    case "awaiting_partial_sums":
      return 3;
    case "bisecting_trees":
      return 4;
    case "awaiting_tree_proof":
      return 5;
    default:
      return 6;
  }
}

export function DisputeGamePage({ roundId }: { roundId: number }) {
  const [round, setRound] = useState<RoundStatus | null>(null);
  const [dispute, setDispute] = useState<DisputeState | null>(null);
  const [commitment, setCommitment] = useState<PartialSumCommitment | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [modelOnChain, setModelOnChain] = useState<{ locked: boolean; nTrees: number; root: string } | null>(null);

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

      // DisputeGame reads nTrees from ModelRegistry, so without an on-chain
      // model commitment the level-two interval collapses to [0, 0) and the
      // dispute cannot finish. Better to say so up front than to let someone
      // bisect their way into a dead end.
      const registry = new Contract(ADDRESSES.ModelRegistry, modelRegistryAbi, asChallenger.runner);
      const locked: boolean = await registry.modelLocked();
      const m = await registry.model();
      setModelOnChain({ locked, nTrees: Number(m.nTrees), root: m.merkleRoot });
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

  const modelReady = modelOnChain?.locked && modelOnChain.nTrees > 0;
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

      {!modelReady && (
        <div className="border border-tag-ink/30 bg-tag-soft/50 px-4 py-3">
          <p className="text-sm font-medium text-tag-ink">This round&rsquo;s model is not committed on-chain</p>
          <p className="mt-1 text-xs leading-relaxed text-ink-soft">
            The dispute game reads the tree count from ModelRegistry, and it currently reads{" "}
            <span className="tabular">{modelOnChain?.nTrees ?? 0}</span>. A dispute opened now would bisect the
            trace correctly and then stall, because there would be no trees to bisect. Run{" "}
            <span className="tabular">ROUND_ID={roundId} npx hardhat run scripts/commit-model.js</span> first.
          </p>
        </div>
      )}

      <section className="border border-rule bg-ground-raised p-6">
        <h3 className="text-sm font-semibold text-ink">What is being disputed</h3>
        <div className="mt-3">
          <CopyField label="Evaluation trace root" value={round.eval_trace_root} />
          <CopyField label="Trace steps" value={String(round.n_steps)} />
          <CopyField label="Trees in the model" value={String(round.n_trees)} />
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
          ) : dispute.state === "awaiting_partial_sums" ? (
            <button
              disabled={busy !== null}
              onClick={() =>
                step("committing", async () => {
                  const c = await commitTreeOutputs(games().asOracle, roundId, dispute.id, VALIDATION_POINT);
                  setCommitment(c);
                  return `Oracle committed ${c.tree_outputs.length} per-tree outputs.`;
                })
              }
              className="border border-ink px-4 py-2 text-sm font-medium text-ink transition-colors hover:bg-ink hover:text-ground disabled:opacity-50"
            >
              {busy ? "Working…" : "Commit per-tree outputs"}
            </button>
          ) : dispute.state === "bisecting_trees" ? (
            <button
              disabled={busy !== null}
              onClick={() =>
                step("bisecting", async () => {
                  const mid = Math.floor((dispute.l2Lo + dispute.l2Hi) / 2);
                  await bisectTrees(games().asChallenger, roundId, dispute, false);
                  return `Level 2: contested the right half at tree ${mid}.`;
                })
              }
              className="border border-ink px-4 py-2 text-sm font-medium text-ink transition-colors hover:bg-ink hover:text-ground disabled:opacity-50"
            >
              {busy ? "Working…" : `Bisect trees [${dispute.l2Lo}, ${dispute.l2Hi})`}
            </button>
          ) : (
            <>
              <button
                disabled={busy !== null || !commitment}
                onClick={() =>
                  step("proving", async () => {
                    await submitTreeProof(games().asOracle, roundId, dispute, commitment!, true);
                    return `Oracle submitted its real output for tree ${dispute.isolatedTreeIdx}.`;
                  })
                }
                className="border border-ink px-4 py-2 text-sm font-medium text-ink transition-colors hover:bg-ink hover:text-ground disabled:opacity-50"
              >
                {busy ? "Working…" : "Submit the honest output"}
              </button>
              <button
                disabled={busy !== null || !commitment}
                onClick={() =>
                  step("proving", async () => {
                    await submitTreeProof(games().asOracle, roundId, dispute, commitment!, false);
                    return `Oracle submitted a FALSE output for tree ${dispute.isolatedTreeIdx}.`;
                  })
                }
                className="border border-tag bg-tag px-4 py-2 text-sm font-medium text-ground transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                {busy ? "Working…" : "Submit a lie instead"}
              </button>
            </>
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
            Tree {dispute.isolatedTreeIdx} is isolated. The chain will replay it and compare against whatever the
            oracle claims, so submitting a lie here is caught by execution, not by trust.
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
                : "Oracle wins: the traversal replayed exactly as claimed."}
            </p>
            <p className="mt-0.5 text-xs text-ink-soft">
              Resolved by replaying one tree, not by re-running the computation.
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
