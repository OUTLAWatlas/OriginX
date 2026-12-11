// Thin typed client over the oracle's HTTP API (proxied at /api -> :8000 in dev).

export interface ScreeningChallenge {
  dataset_hash: string;
  message: string;
}

export interface ScreenResult {
  approved: boolean;
  marginal_auc: number;
  threshold: number;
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
  reward_distribution_posted: boolean;
  share_bps: Record<string, number> | null;
  shares_locked: boolean;
}

export interface TraceProof {
  step_index: number;
  tuple: Record<string, number>;
  tuple_hash: string;
  merkle_proof: string[];
  root: string;
}

export interface PartialSumCommitment {
  partial_sum_root: string;
  tree_outputs: number[];
  input_x_hex: string;
  input_x_hash: string;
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
  const resp = await fetch(`/api${path}`, {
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

export function commitPartialSums(roundId: number, validationPoint: number[]): Promise<PartialSumCommitment> {
  return request(`/dispute/rounds/${roundId}/commit-partial-sums`, {
    method: "POST",
    body: JSON.stringify({ validation_point: validationPoint }),
  });
}

export function getTreeParams(roundId: number, treeIndex: number): Promise<TreeParams> {
  return request(`/dispute/rounds/${roundId}/tree-params/${treeIndex}`);
}
