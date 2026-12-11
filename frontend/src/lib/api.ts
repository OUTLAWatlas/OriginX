// Thin typed client over the oracle's HTTP API (proxied at /api -> :8000 in dev,
// VITE_ORACLE_URL in a deployed build).
import { ORACLE_URL } from "./env";


export interface ScreeningChallenge {
  dataset_hash: string;
  message: string;
}

export interface ScreenResult {
  approved: boolean;
  marginal_auc: number;
  threshold: number;
  quality_score: number;
  quality_bar: number;
  quality_approved: boolean;
  redundancy_approved: boolean;
  /** Present on an approval: what the operator submits to admit on-chain. */
  admission: {
    address: string;
    score: number;
    admission_trace_root: string;
    model_root: string;
    predictions_hash: string;
  } | null;
}

export interface UploadDatasetResult {
  ipfs_cid: string;
  dataset_hash: string;
}

export interface RoundStatus {
  round_id: number;
  model_root: string;
  n_trees: number;
  shapley_computed: boolean;
  shapley_values: number[] | null;
  contributor_addresses: string[] | null;
  eval_trace_root: string | null;
  n_steps: number | null;
  validation_hash: string | null;
  /** Per contributor, x1e6. The payout split is derived from these on-chain. */
  marginal_totals: number[] | null;
  reward_distribution_posted: boolean;
  share_bps: Record<string, number> | null;
  shares_locked: boolean;
}

export interface SeedDemoRoundResult {
  round_id: number;
  model_root: string;
  n_trees: number;
  validation_hash: string;
  validation_points: number;
}

export function seedDemoRound(roundId: number, operatorSignature: string): Promise<SeedDemoRoundResult> {
  return request("/oracle/demo/seed-round", {
    method: "POST",
    body: JSON.stringify({ round_id: roundId, operator_signature: operatorSignature }),
  });
}

export interface TraceProof {
  step_index: number;
  /** Field names match DisputeGame.Step, so it can be passed straight through. */
  step: {
    permutation: number;
    position: number;
    contributor: number;
    score: number;
    modelRoot: string;
    nTrees: number;
    predictionsHash: string;
  };
  tuple_hash: string;
  merkle_proof: string[];
  root: string;
  predictions: number[];
  input_hashes: string[];
  labels_hex: string;
}

export interface ContributorMarginals {
  contributor: number;
  marginals: number[];
  /** Running total after each permutation; the last is the committed total. */
  cumulative: number[];
  total: number;
  k_rounds: number;
  /** This contributor's position in each permutation. */
  positions: number[];
  /** The trace index of the step where they joined, per permutation. */
  step_indices: number[];
}

export interface PointSums {
  input_x_hex: string;
  /** The model's running total after each tree. */
  partial_sums: number[];
}

export interface TreeParams {
  tree_index: number;
  tree_params_hex: string;
  tree_params_bytes: number;
  model_merkle_proof: string[];
  tree_hash: string;
}

export interface ShapReport {
  feature_importances: Record<string, number>;
  top_features: { feature: string; mean_abs_shap: number; direction: "positive" | "negative" }[];
}

export interface ClaimProof {
  address: string;
  amount: string;
  merkle_proof: string[];
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(`${ORACLE_URL}${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...init?.headers },
  });
  if (!resp.ok) {
    const body = await resp.json().catch(() => ({}));
    throw new Error(body.detail ?? `${resp.status} ${resp.statusText}`);
  }
  return resp.json() as Promise<T>;
}

export interface Dataset {
  /** Set when the contribution should be recorded against a contributor. */
  address?: string;
  X: number[][];
  y: number[];
}

export function screenDataset(
  roundId: number,
  newDataset: Dataset,
  threshold = 0.005,
  signature?: string,
): Promise<ScreenResult> {
  return request(`/oracle/rounds/${roundId}/screen`, {
    method: "POST",
    body: JSON.stringify({ new_dataset: newDataset, threshold, signature }),
  });
}

/** The exact message the oracle wants signed for this dataset. */
export function getScreeningChallenge(roundId: number, dataset: Dataset): Promise<ScreeningChallenge> {
  return request(`/oracle/rounds/${roundId}/screening-challenge`, {
    method: "POST",
    body: JSON.stringify(dataset),
  });
}

export function uploadDataset(dataset: Dataset): Promise<UploadDatasetResult> {
  return request("/contributors/upload-dataset", { method: "POST", body: JSON.stringify(dataset) });
}

export function getRoundStatus(roundId: number): Promise<RoundStatus> {
  return request(`/oracle/rounds/${roundId}`);
}

export interface LockedShares {
  round_id: number;
  contributors: string[];
  share_bps: number[];
  total_bps: number;
  chain_checked: boolean;
  k_rounds: number;
  estimated_bps_gap: number;
}

export function lockShares(roundId: number, operatorSignature: string): Promise<LockedShares> {
  const q = new URLSearchParams({ operator_signature: operatorSignature });
  return request(`/oracle/rounds/${roundId}/lock-shares?${q}`, { method: "POST" });
}

export function getShapReport(roundId: number): Promise<ShapReport> {
  return request(`/oracle/rounds/${roundId}/shap-report`);
}

export function getClaimProof(roundId: number, address: string): Promise<ClaimProof> {
  return request(`/oracle/rounds/${roundId}/claim-proof/${address}`);
}

export function getTraceProof(roundId: number, stepIndex: number): Promise<TraceProof> {
  return request(`/dispute/rounds/${roundId}/trace-proof/${stepIndex}`);
}

export interface PendingAdmission {
  address: string;
  /** Standalone AUC x 1e6, which the chain compares against its quality bar. */
  score: number;
  admission_trace_root: string;
  quality_score: number;
}

export function getPendingAdmissions(roundId: number): Promise<{ pending: PendingAdmission[] }> {
  return request(`/oracle/rounds/${roundId}/pending-admissions`);
}

export function getContributorMarginals(roundId: number, contributor: number): Promise<ContributorMarginals> {
  return request(`/dispute/rounds/${roundId}/contributors/${contributor}/marginals`);
}

export function getPointSums(roundId: number, step: number, point: number): Promise<PointSums> {
  return request(`/dispute/rounds/${roundId}/steps/${step}/points/${point}`);
}

export function getTreeParams(roundId: number, step: number, treeIndex: number): Promise<TreeParams> {
  return request(`/dispute/rounds/${roundId}/steps/${step}/trees/${treeIndex}`);
}
