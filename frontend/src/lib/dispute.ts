import type { Contract } from "ethers";
import { AbiCoder, concat, keccak256, parseEther, ZeroHash } from "ethers";

import { getContributorMarginals, getPointSums, getTraceProof, getTreeParams } from "./api";
import type { ContributorMarginals, PointSums } from "./api";

export const MIN_BOND = parseEther("0.01");

// Mirrors DisputeGame.GameState.
export const GAME_STATES = [
  "awaiting_response",
  "bisecting_trace",
  "awaiting_reveal",
  "awaiting_point",
  "awaiting_partial_sums",
  "bisecting_trees",
  "awaiting_tree_proof",
  "challenger_wins",
  "oracle_wins",
] as const;
export type GameState = (typeof GAME_STATES)[number];

export const PROVIDER_DISPUTE = 0;
export const BUYER_DISPUTE = 1;
/** A dispute over one contributor's total, which the payout split comes from. */
export const SHARES_DISPUTE = 2;

export interface DisputeState {
  id: number;
  challenger: string;
  oracle: string;
  evalTraceRoot: string;
  l1Lo: number;
  l1Hi: number;
  l2Lo: number;
  l2Hi: number;
  isolatedTreeIdx: number;
  /** For a shares dispute, the contributor index under dispute. */
  subject: number;
  roundId: number;
  state: GameState;
  kind: number;
  challengerBond: bigint;
  oracleBond: bigint;
}

export async function fetchDispute(game: Contract, id: number): Promise<DisputeState | null> {
  const d = await game.disputes(id);
  if (d.challenger === "0x0000000000000000000000000000000000000000") return null;
  return {
    id,
    challenger: d.challenger,
    oracle: d.oracle,
    evalTraceRoot: d.evalTraceMerkleRoot,
    l1Lo: Number(d.l1Lo),
    l1Hi: Number(d.l1Hi),
    l2Lo: Number(d.l2Lo),
    l2Hi: Number(d.l2Hi),
    isolatedTreeIdx: Number(d.isolatedTreeIdx),
    subject: Number(d.subject),
    roundId: Number(d.roundId),
    state: GAME_STATES[Number(d.state)],
    kind: Number(d.kind),
    challengerBond: d.challengerBond,
    oracleBond: d.oracleBond,
  };
}

export async function latestDisputeId(game: Contract): Promise<number> {
  return Number(await game.disputeCount());
}

export async function initiateDispute(
  game: Contract,
  roundId: number,
  evalTraceRoot: string,
  totalSteps: number,
  kind: number,
  /** The contributor index under dispute; only read for a shares dispute. */
  subject = 0,
): Promise<number> {
  await (
    await game.initiateDispute(roundId, evalTraceRoot, totalSteps, kind, subject, { value: MIN_BOND })
  ).wait();
  return latestDisputeId(game);
}

export async function respondToDispute(game: Contract, id: number): Promise<void> {
  await (await game.respondToDispute(id, { value: MIN_BOND })).wait();
}

/**
 * One level-one bisection step: halve the contested interval of the evaluation
 * trace. The midpoint's tuple hash and Merkle proof come from the oracle, which
 * is the party that holds the trace; the contract checks them against the root
 * committed when the dispute opened, so a fabricated proof cannot pass.
 */
export async function bisectTrace(
  game: Contract,
  roundId: number,
  d: DisputeState,
  challengerDisputesLeft: boolean,
): Promise<void> {
  const mid = Math.floor((d.l1Lo + d.l1Hi) / 2);
  const proof = await getTraceProof(roundId, mid);
  await (await game.bisectL1(d.id, mid, proof.tuple_hash, proof.merkle_proof, challengerDisputesLeft)).wait();
}

/**
 * The oracle commits a contributor's running marginal totals, permutation by
 * permutation. A shares dispute skips Level 1 entirely: the claim spans every
 * permutation, so it is the permutations that get bisected.
 *
 * `honest = false` inflates an early one, to show the chain catching it. The
 * last must stay equal to the total the chain derived the split from, or the
 * contract rejects the commitment outright.
 */
export async function commitMarginals(
  game: Contract,
  roundId: number,
  d: DisputeState,
  contributor: number,
  honest: boolean,
): Promise<ContributorMarginals> {
  const real = await getContributorMarginals(roundId, contributor);
  const cumulative = [...real.cumulative];
  if (!honest && cumulative.length > 1) cumulative[0] += 250_000;
  const root = sumLayers(cumulative).at(-1)![0];
  await (await game.commitL2(d.id, root, sumProof(cumulative, cumulative.length - 1))).wait();
  return { ...real, cumulative };
}

/** A step the contract will not read, for a marginal taken from an empty coalition. */
const NO_STEP = {
  permutation: 0,
  position: 0,
  contributor: 0,
  score: 0,
  modelRoot: ZeroHash,
  nTrees: 0,
  predictionsHash: ZeroHash,
};

/**
 * Terminal move of a shares dispute: the marginal in the one isolated
 * permutation, against the two trace steps it is the difference of.
 */
export async function proveMarginal(
  game: Contract,
  roundId: number,
  d: DisputeState,
  committed: ContributorMarginals,
): Promise<void> {
  const k = d.isolatedTreeIdx; // the isolated permutation
  const sums = committed.cumulative;
  const at = await getTraceProof(roundId, committed.step_indices[k]);
  // At position zero the coalition before them is empty, and the contract uses
  // its own constant for that score rather than reading a step.
  const before =
    committed.positions[k] > 0 ? await getTraceProof(roundId, committed.step_indices[k] - 1) : null;

  await (
    await game.proveMarginal(
      d.id,
      at.step,
      at.merkle_proof,
      before?.step ?? NO_STEP,
      before?.merkle_proof ?? [],
      k === 0 ? 0 : sums[k - 1],
      k === 0 ? [] : sumProof(sums, k - 1),
      sums[k],
      sumProof(sums, k),
    )
  ).wait();
}

/** The oracle opens the isolated step; the chain recomputes its score. */
export async function revealStep(game: Contract, roundId: number, d: DisputeState): Promise<number> {
  const t = await getTraceProof(roundId, d.l1Lo);
  await (
    await game.revealStep(d.id, t.step, t.predictions, t.input_hashes, t.labels_hex, t.merkle_proof)
  ).wait();
  return t.step.score;
}

/** The challenger names the prediction it wants the model run on. */
export async function challengePoint(game: Contract, roundId: number, d: DisputeState, point: number): Promise<void> {
  const t = await getTraceProof(roundId, d.l1Lo);
  await (await game.challengePoint(d.id, point, t.predictions, t.input_hashes, t.labels_hex)).wait();
}

/**
 * Merkle layers over the running sums, matching oracle/merkle/partial_sum_tree.py:
 * ordered pairs, last leaf repeated up to a power of two.
 */
function sumLayers(sums: number[]): string[][] {
  const coder = AbiCoder.defaultAbiCoder();
  let layer = sums.map((v, i) => keccak256(coder.encode(["uint256", "int256"], [i, v])));
  while (layer.length & (layer.length - 1)) layer.push(layer[layer.length - 1]);
  const layers = [layer];
  while (layer.length > 1) {
    const prev = layer;
    layer = Array.from({ length: prev.length / 2 }, (_, i) => keccak256(concat([prev[2 * i], prev[2 * i + 1]])));
    layers.push(layer);
  }
  return layers;
}

function sumProof(sums: number[], index: number): string[] {
  return sumLayers(sums)
    .slice(0, -1)
    .map((layer, depth) => layer[(index >> depth) ^ 1]);
}

/**
 * The oracle commits its running sums for the challenged input.
 *
 * `honest = false` falsifies the sum after the first tree, to show the chain
 * catching it. The last sum must stay equal to the claimed prediction or the
 * contract rejects the commitment outright.
 */
export async function commitSums(
  game: Contract,
  roundId: number,
  d: DisputeState,
  point: number,
  honest: boolean,
): Promise<PointSums> {
  const real = await getPointSums(roundId, d.l1Lo, point);
  const sums = [...real.partial_sums];
  if (!honest && sums.length > 1) sums[0] += 999_999;
  const root = sumLayers(sums).at(-1)![0];
  await (await game.commitL2(d.id, root, sumProof(sums, sums.length - 1))).wait();
  return { ...real, partial_sums: sums };
}

/** Halves the contested interval: the model's trees, or a shares dispute's permutations. */
export async function bisectTrees(
  game: Contract,
  sums: number[],
  d: DisputeState,
  challengerDisputesLeft: boolean,
): Promise<void> {
  const mid = Math.floor((d.l2Lo + d.l2Hi) / 2);
  await (
    await game.bisectL2(d.id, mid, sums[mid - 1], sumProof(sums, mid - 1), challengerDisputesLeft)
  ).wait();
}

/**
 * The terminal step: replay the one isolated tree on-chain and compare it with
 * the jump in the committed sums across it.
 */
export async function submitTreeProof(
  game: Contract,
  roundId: number,
  d: DisputeState,
  committed: PointSums,
): Promise<void> {
  const tree = d.isolatedTreeIdx;
  const sums = committed.partial_sums;
  const params = await getTreeParams(roundId, d.l1Lo, tree);
  await (
    await game.submitTreeProof(
      d.id,
      params.tree_params_hex,
      params.model_merkle_proof,
      committed.input_x_hex,
      tree === 0 ? 0 : sums[tree - 1],
      tree === 0 ? [] : sumProof(sums, tree - 1),
      sums[tree],
      sumProof(sums, tree),
    )
  ).wait();
}

export function isResolved(state: GameState): boolean {
  return state === "challenger_wins" || state === "oracle_wins";
}
