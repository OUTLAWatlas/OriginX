import type { Contract } from "ethers";
import { AbiCoder, concat, keccak256, parseEther } from "ethers";

import { commitPartialSums, getTraceProof, getTreeParams } from "./api";
import type { PartialSumCommitment } from "./api";

export const MIN_BOND = parseEther("0.01");

// Mirrors DisputeGame.GameState.
export const GAME_STATES = [
  "awaiting_response",
  "bisecting_trace",
  "awaiting_partial_sums",
  "bisecting_trees",
  "awaiting_tree_proof",
  "challenger_wins",
  "oracle_wins",
] as const;
export type GameState = (typeof GAME_STATES)[number];

export const PROVIDER_DISPUTE = 0;
export const BUYER_DISPUTE = 1;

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
): Promise<number> {
  await (await game.initiateDispute(roundId, evalTraceRoot, totalSteps, kind, { value: MIN_BOND })).wait();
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
 * Merkle layers over the per-tree outputs, matching oracle/merkle/partial_sum_tree.py:
 * ordered pairs, last leaf repeated up to a power of two. Built here so the demo
 * can commit a false output and still prove it.
 */
function outputLayers(outputs: number[]): string[][] {
  const coder = AbiCoder.defaultAbiCoder();
  let layer = outputs.map((v, i) => keccak256(coder.encode(["uint256", "int256"], [i, v])));
  while (layer.length & (layer.length - 1)) layer.push(layer[layer.length - 1]);
  const layers = [layer];
  while (layer.length > 1) {
    const prev = layer;
    layer = Array.from({ length: prev.length / 2 }, (_, i) => keccak256(concat([prev[2 * i], prev[2 * i + 1]])));
    layers.push(layer);
  }
  return layers;
}

function outputProof(outputs: number[], index: number): string[] {
  return outputLayers(outputs)
    .slice(0, -1)
    .map((layer, depth) => layer[(index >> depth) ^ 1]);
}

/**
 * The oracle commits its per-tree outputs for the isolated evaluation step.
 *
 * Returns the commitment because the terminal proof needs the exact same one:
 * the endpoint recomputes from the validation point it is given, so asking it
 * again later with a different point would commit to different outputs.
 *
 * `honest = false` falsifies the last tree's output, to show the chain catching
 * it. The lie has to happen here: the terminal proof only accepts what was
 * committed.
 */
export async function commitTreeOutputs(
  game: Contract,
  roundId: number,
  disputeId: number,
  validationPoint: number[],
  honest: boolean,
): Promise<PartialSumCommitment> {
  const real = await commitPartialSums(roundId, validationPoint);
  const outputs = [...real.tree_outputs];
  if (!honest) outputs[outputs.length - 1] += 999_999;
  const root = outputLayers(outputs).at(-1)![0];
  const committed = { ...real, tree_outputs: outputs, partial_sum_root: root };
  await (await game.commitL2(disputeId, committed.partial_sum_root, committed.input_x_hash)).wait();
  return committed;
}

export async function bisectTrees(
  game: Contract,
  committed: PartialSumCommitment,
  d: DisputeState,
  challengerDisputesLeft: boolean,
): Promise<void> {
  const mid = Math.floor((d.l2Lo + d.l2Hi) / 2);
  const { tree_outputs } = committed;
  await (
    await game.bisectL2(d.id, mid, tree_outputs[mid], outputProof(tree_outputs, mid), challengerDisputesLeft)
  ).wait();
}

/**
 * The terminal step: replay the one isolated tree on-chain and compare it with
 * the output the oracle committed for it.
 */
export async function submitTreeProof(
  game: Contract,
  roundId: number,
  d: DisputeState,
  committed: PartialSumCommitment,
): Promise<void> {
  const params = await getTreeParams(roundId, d.isolatedTreeIdx);
  await (
    await game.submitTreeProof(
      d.id,
      params.tree_params_hex,
      params.model_merkle_proof,
      committed.input_x_hex,
      committed.tree_outputs[d.isolatedTreeIdx],
      outputProof(committed.tree_outputs, d.isolatedTreeIdx),
    )
  ).wait();
}

export function isResolved(state: GameState): boolean {
  return state === "challenger_wins" || state === "oracle_wins";
}
