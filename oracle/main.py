"""M5: FastAPI oracle wrapping the M2/M3/M7 core (TMC-Shapley, Merkle trees,
LOO pre-filter, SHAP reports) behind the subset of Section 18's API that a
DisputeInterface and a contributor portal actually need.

Not included yet: IPFS-backed dataset intake (M8 adds ipfs_cid to
/contributors/screen), auth. Contributor data is accepted inline for now.
"""

from __future__ import annotations

from typing import List, Optional

import numpy as np
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel
from web3 import Web3
from xgboost import XGBClassifier

from ipfs.client import IPFSClient
from ipfs.dataset import canonical_dataset_bytes, dataset_hash
from merkle.eval_trace_tree import build_eval_trace_tree, eval_trace_proof, tuple_hash
from merkle.reward_tree import build_reward_tree, reward_proof
from shapley.loo_filter import loo_screen
from shapley.precision import DEFAULT_TOLERANCE_BPS, estimated_bps_gap, minimum_k_for
from shapley.quality_gate import AUTO_CARRY_BAR, admission_bar, standalone_quality_score
from shapley.rewards import compute_reward_amounts
from shapley.shap_reporter import shap_report
from shapley.shares import share_bps_by_address
from shapley.tmc_shapley import get_permutation, seed_to_int, tmc_shapley
from shapley.tree_serializer import build_model_tree, model_tree_proof, serialize_tree_to_calldata
from shapley.verifiable import VerifiableUtility, commit_validation, running_sums
import auth
import chain
import store
from store import (
    Round,
    contributors_at_or_above,
    create_round,
    get_locked_score,
    get_round,
    lock_contributor_score,
)

app = FastAPI(title="ShapleyChain Oracle (MVP)")
ipfs_client = IPFSClient()

# Restore whatever a previous run left behind. Rounds hold the committed seed
# and the evaluation trace a dispute is opened against, so losing them on
# restart loses the protocol's memory, not just a cache.
if store.load():
    pass


@app.middleware("http")
async def persist_after_mutations(request, call_next):
    """Mirror state to disk after anything that could have changed it.

    Rounds are mutated by direct attribute assignment all over this module, so
    a save hook on the store itself would miss most of them. Catching it at the
    request boundary cannot.
    """
    response = await call_next(request)
    if request.method in ("POST", "PUT", "PATCH", "DELETE") and response.status_code < 400:
        store.save()
    return response


def _hex(b: bytes) -> str:
    return "0x" + b.hex()


def _require_round(round_id: int) -> Round:
    try:
        return get_round(round_id)
    except KeyError:
        raise HTTPException(404, f"round {round_id} not found")


# ---- request/response models ----------------------------------------------


class CommitModelRequest(BaseModel):
    operator_signature: Optional[str] = None
    trees: List[dict]  # XGBoost get_dump(dump_format="json") entries, already parsed
    max_depth: int = 6


class CommitModelResponse(BaseModel):
    round_id: int
    model_root: str
    tree_hashes: List[str]
    n_trees: int


class ContributorData(BaseModel):
    X: List[List[float]]
    y: List[int]
    address: Optional[str] = None  # required only where a reward must later be claimed


class RunShapleyRequest(BaseModel):
    operator_signature: Optional[str] = None
    # Only for the inline path. With use_registered_set the seed is read from the
    # chain, and a different one here is refused.
    seed_hex: Optional[str] = None
    # Supplied inline for the low-level/synthetic path (the dispute demo). Set
    # use_registered_set instead to value the round's real screened + carried
    # contributors, which is the path a live round takes.
    contributors: List[ContributorData] = []
    validation_X: List[List[float]] = []
    validation_y: List[int] = []
    use_registered_set: bool = False
    k_rounds: int = 50
    model_params: dict = {"n_estimators": 20, "max_depth": 3, "learning_rate": 0.3}


class RunShapleyResponse(BaseModel):
    round_id: int
    shapley_values: List[float]
    eval_trace_root: str
    n_steps: int


class CommitValidationSetRequest(BaseModel):
    operator_signature: Optional[str] = None
    validation_X: List[List[float]]
    validation_y: List[int]


class CommitValidationSetResponse(BaseModel):
    n_points: int
    validation_hash: str  # for ModelRegistry.commitValidationSet


class ScreenRequest(BaseModel):
    new_dataset: ContributorData
    model_params: dict = {"n_estimators": 20, "max_depth": 3, "learning_rate": 0.3}
    threshold: float = 0.005
    # Signature over auth.contributor_message(round_id, dataset_hash). Required
    # whenever new_dataset.address is set, because an approved screening writes
    # to that address's ledger record.
    signature: Optional[str] = None


class ScreeningChallengeResponse(BaseModel):
    dataset_hash: str
    message: str


class ScreenResponse(BaseModel):
    approved: bool  # redundancy_approved AND quality_approved
    marginal_auc: float
    threshold: float
    quality_score: float  # standalone 10*AUC -- PROTOCOL.md s3.1
    quality_bar: float  # the quality_score this contribution needed to clear
    quality_approved: bool
    redundancy_approved: bool


class ShapReportResponse(BaseModel):
    feature_importances: dict
    top_features: List[dict]


class UploadDatasetResponse(BaseModel):
    ipfs_cid: str
    dataset_hash: str


class FinalizeDistributionRequest(BaseModel):
    operator_signature: Optional[str] = None
    total_reward_wei: str  # decimal string -- avoids float precision loss over the wire


class FinalizeDistributionResponse(BaseModel):
    reward_root: str
    amounts: dict  # address -> amount, both as strings


class AssembledContributor(BaseModel):
    address: str
    quality_score: float
    earned_in_round: int
    carried_forward: bool  # False when screened into this round directly


class ContributorSetResponse(BaseModel):
    round_id: int
    contributors: List[AssembledContributor]
    auto_carry_bar: float


class LockSharesResponse(BaseModel):
    round_id: int
    contributors: List[str]
    share_bps: List[int]
    total_bps: int
    chain_checked: bool  # False when the chain was unreachable and the gate was skipped
    k_rounds: int
    estimated_bps_gap: float  # how far this split may sit from exact Shapley


class ClaimProofResponse(BaseModel):
    address: str
    amount: str
    merkle_proof: List[str]


# ---- endpoints ---------------------------------------------------------


@app.post("/oracle/commit-model", response_model=CommitModelResponse)
def commit_model(req: CommitModelRequest) -> CommitModelResponse:
    auth.require_operator("commit-model", 0, req.operator_signature)
    model_root, tree_hashes = build_model_tree(req.trees)
    r = create_round(req.trees, tree_hashes, model_root, req.max_depth)
    return CommitModelResponse(
        round_id=r.round_id,
        model_root=_hex(model_root),
        tree_hashes=[_hex(h) for h in tree_hashes],
        n_trees=len(req.trees),
    )


@app.post("/oracle/rounds/{round_id}/run-shapley", response_model=RunShapleyResponse)
def run_shapley(round_id: int, req: RunShapleyRequest) -> RunShapleyResponse:
    auth.require_operator("run-shapley", round_id, req.operator_signature)
    r = _require_round(round_id)

    if req.use_registered_set:
        records = contributors_at_or_above(AUTO_CARRY_BAR)
        if not records:
            raise HTTPException(
                409,
                f"no contributor has a locked quality score at or above the {AUTO_CARRY_BAR} "
                "auto-carry bar, so this round has nothing to value",
            )
        if r.validation_X is None or r.validation_y is None:
            raise HTTPException(409, "validation set not committed yet for this round")
        # The operator picks neither the seed nor who is in: both come from the
        # chain, or the operator could try seeds until the split suited them.
        try:
            seed_hex = chain.round_seed(round_id)
            if seed_hex is None:
                raise HTTPException(409, f"round {round_id} has no seed revealed on-chain yet")
            records = [
                rec
                for rec in records
                if chain.is_registered(
                    rec.earned_in_round,
                    rec.address,
                    dataset_hash(canonical_dataset_bytes(rec.dataset[0].tolist(), rec.dataset[1].tolist())),
                )
            ]
        except chain.ChainUnavailable as e:
            raise HTTPException(503, f"cannot read the seed and registrations from the chain ({e})")
        if req.seed_hex and seed_to_int(req.seed_hex) != seed_to_int(seed_hex):
            raise HTTPException(409, "seed_hex does not match the seed revealed on-chain")
        if not records:
            raise HTTPException(409, "no contributor above the bar has registered and staked on-chain")
        datasets = [rec.dataset for rec in records]
        supplied_addresses = [rec.address for rec in records]
        val_X, val_y = r.validation_X, r.validation_y
    else:
        if not req.contributors:
            raise HTTPException(422, "supply contributors, or set use_registered_set to value the round's own set")
        datasets = [(np.array(c.X), np.array(c.y)) for c in req.contributors]
        supplied_addresses = [c.address for c in req.contributors]
        val_X, val_y = np.array(req.validation_X), np.array(req.validation_y)
        if not req.seed_hex:
            raise HTTPException(422, "seed_hex is required when contributors are supplied inline")
        seed_hex = req.seed_hex
    n = len(datasets)

    try:
        validation = commit_validation(val_X, val_y)
        utility = VerifiableUtility(datasets, validation, req.model_params)
    except ValueError as e:
        raise HTTPException(422, str(e))
    # An empty coalition scores 0.5 (random), the same baseline the trace uses.
    shapley_values = tmc_shapley(seed_hex, n, utility, k_rounds=req.k_rounds, empty_value=0.5)

    seed_int = seed_to_int(seed_hex)
    tuples, hashes, records = [], [], []
    for k in range(req.k_rounds):
        perm = get_permutation(seed_int, k, n)
        for pos, idx in enumerate(perm):
            rec = utility.record(perm[: pos + 1])
            hashes.append(
                tuple_hash(k, pos, idx, rec.score, rec.model_root, len(rec.trees), rec.predictions_hash)
            )
            tuples.append(
                {
                    "permutation": k,
                    "position": pos,
                    "contributor": idx,
                    "score": rec.score,
                    "modelRoot": _hex(rec.model_root),
                    "nTrees": len(rec.trees),
                    "predictionsHash": _hex(rec.predictions_hash),
                }
            )
            records.append(rec)

    r.shapley_values = shapley_values
    r.from_chain = req.use_registered_set
    r.tuple_hashes = hashes
    r.tuples = tuples
    r.step_records = records
    r.validation = validation
    r.eval_trace_root = build_eval_trace_tree(hashes)
    if all(supplied_addresses):
        try:
            r.contributor_addresses = [Web3.to_checksum_address(a) for a in supplied_addresses]
        except ValueError as e:
            raise HTTPException(400, f"invalid contributor address: {e}")

    # Fit once on the full contributor set -- reused by the SHAP report
    # endpoint so a contributor can see *why* the model scored the way it did.
    full_model = XGBClassifier(**req.model_params, verbosity=0)
    full_model.fit(np.vstack([d[0] for d in datasets]), np.concatenate([d[1] for d in datasets]))
    r.fitted_model = full_model
    r.validation_X = val_X
    r.validation_y = val_y

    return RunShapleyResponse(
        round_id=round_id,
        shapley_values=shapley_values,
        eval_trace_root=_hex(r.eval_trace_root),
        n_steps=len(hashes),
    )


@app.get("/oracle/rounds/{round_id}")
def round_status(round_id: int) -> dict:
    r = _require_round(round_id)
    return {
        "round_id": r.round_id,
        "model_root": _hex(r.model_root),
        "n_trees": len(r.tree_dumps),
        "shapley_computed": r.shapley_values is not None,
        "shapley_values": r.shapley_values,
        "contributor_addresses": r.contributor_addresses,
        "eval_trace_root": _hex(r.eval_trace_root) if r.eval_trace_root else None,
        "n_steps": len(r.tuple_hashes) if r.tuple_hashes else None,
        "validation_hash": _hex(r.validation.commitment) if r.validation else None,
        "reward_distribution_posted": r.reward_root is not None,
        "share_bps": r.share_bps,
        "shares_locked": r.share_bps is not None,
    }


def _require_step(r: Round, step_index: int):
    if not r.step_records or not 0 <= step_index < len(r.step_records):
        raise HTTPException(404, "step not found -- has run-shapley been called for this round?")
    return r.step_records[step_index]


@app.get("/dispute/rounds/{round_id}/trace-proof/{step_index}")
def trace_proof(round_id: int, step_index: int) -> dict:
    """Everything needed to bisect to, and then reveal, one evaluation step."""
    r = _require_round(round_id)
    rec = _require_step(r, step_index)
    return {
        "step_index": step_index,
        "step": r.tuples[step_index],
        "tuple_hash": _hex(r.tuple_hashes[step_index]),
        "merkle_proof": [_hex(p) for p in eval_trace_proof(r.tuple_hashes, step_index)],
        "root": _hex(r.eval_trace_root),
        "predictions": rec.predictions,
        "input_hashes": [_hex(h) for h in r.validation.input_hashes],
        "labels_hex": _hex(r.validation.labels),
    }


@app.get("/dispute/rounds/{round_id}/steps/{step_index}/points/{point}")
def point_sums(round_id: int, step_index: int, point: int) -> dict:
    """The step's model, run on one validation point: its running tree sums."""
    r = _require_round(round_id)
    rec = _require_step(r, step_index)
    if not 0 <= point < len(r.validation.inputs):
        raise HTTPException(404, "validation point out of range")
    return {
        "input_x_hex": _hex(r.validation.inputs[point]),
        "partial_sums": running_sums(rec.trees, r.validation.points_fixed[point]),
    }


@app.get("/dispute/rounds/{round_id}/steps/{step_index}/trees/{tree_index}")
def tree_params(round_id: int, step_index: int, tree_index: int) -> dict:
    r = _require_round(round_id)
    rec = _require_step(r, step_index)
    if not 0 <= tree_index < len(rec.trees):
        raise HTTPException(404, "tree index out of range")
    calldata = serialize_tree_to_calldata(rec.trees[tree_index])
    return {
        "tree_index": tree_index,
        "tree_params_hex": _hex(calldata),
        "tree_params_bytes": len(calldata),
        "model_merkle_proof": [_hex(p) for p in model_tree_proof(rec.tree_hashes, tree_index)],
        "tree_hash": _hex(rec.tree_hashes[tree_index]),
    }


@app.post("/oracle/rounds/{round_id}/commit-validation-set", response_model=CommitValidationSetResponse)
def commit_validation_set(round_id: int, req: CommitValidationSetRequest) -> CommitValidationSetResponse:
    auth.require_operator("commit-validation-set", round_id, req.operator_signature)
    """Seals the round's held-out validation set (doc Attack Vector 1: this
    must happen before registration/screening opens, and never changes after).
    """
    r = _require_round(round_id)
    try:
        validation = commit_validation(req.validation_X, req.validation_y)
    except ValueError as e:
        raise HTTPException(422, str(e))
    r.validation = validation
    r.validation_X = np.array(req.validation_X)
    r.validation_y = np.array(req.validation_y)
    return CommitValidationSetResponse(n_points=len(req.validation_X), validation_hash=_hex(validation.commitment))


@app.post("/oracle/rounds/{round_id}/screening-challenge", response_model=ScreeningChallengeResponse)
def screening_challenge(round_id: int, req: ContributorData) -> ScreeningChallengeResponse:
    """The exact message a contributor must sign to submit this dataset.

    The oracle states it rather than the client deriving it. The digest is taken
    over Python's canonical JSON, and reproducing those bytes in JavaScript is a
    trap: the separators differ and 1.0 renders as 1, so a client-side
    reimplementation would hash different bytes and every signature would fail
    for reasons nobody could see. Binding is unaffected: the digest still covers
    the submitted data, so a signature cannot be replayed onto different data.
    """
    _require_round(round_id)
    digest = _hex(dataset_hash(canonical_dataset_bytes(req.X, req.y)))
    return ScreeningChallengeResponse(dataset_hash=digest, message=auth.contributor_message(round_id, digest))


@app.post("/oracle/rounds/{round_id}/screen", response_model=ScreenResponse)
def screen(round_id: int, req: ScreenRequest) -> ScreenResponse:
    """Two-part admission gate (PROTOCOL.md s3): a contribution must clear
    both checks to be accepted. O(1) model trainings either way, run before a
    dataset is accepted for registration.

    Round-scoped, not client-supplied: the validation set and the existing
    accepted pool both live server-side. A browser client only ever submits
    the *new* dataset -- trusting a client-supplied validation set or pool
    would let a contributor manufacture their own approval.

    1. Redundancy (existing LOO screen): does this add real information on
       top of what's already accepted, or is it a near-duplicate?
    2. Standalone quality: is this data good on its own merits, independent
       of the current pool -- so a top-tier contribution isn't penalized
       just for arriving after the pool is already strong.
    """
    r = _require_round(round_id)
    if r.validation_X is None or r.validation_y is None:
        raise HTTPException(409, "validation set not committed yet for this round")

    new_dataset = (np.array(req.new_dataset.X), np.array(req.new_dataset.y))

    # An approved screening writes to the address's ledger record, replacing
    # whatever it carried forward. Prove control of it before touching it.
    address = None
    if req.new_dataset.address:
        digest = _hex(dataset_hash(canonical_dataset_bytes(req.new_dataset.X, req.new_dataset.y)))
        address = auth.require_address_ownership(
            req.new_dataset.address,
            auth.contributor_message(round_id, digest),
            req.signature,
        )

    redundancy_approved, marginal = loo_screen(
        new_dataset, r.accepted_datasets, r.validation_X, r.validation_y, req.model_params, req.threshold
    )

    quality_score = standalone_quality_score(new_dataset, r.validation_X, r.validation_y, req.model_params)
    prior_score = get_locked_score(address) if address else None
    quality_bar = admission_bar(prior_score)
    quality_approved = quality_score >= quality_bar

    approved = redundancy_approved and quality_approved
    if approved:
        r.accepted_datasets.append(new_dataset)
        if address:
            lock_contributor_score(address, quality_score, new_dataset, round_id)

    return ScreenResponse(
        approved=approved,
        marginal_auc=marginal,
        threshold=req.threshold,
        quality_score=quality_score,
        quality_bar=quality_bar,
        quality_approved=quality_approved,
        redundancy_approved=redundancy_approved,
    )


@app.get("/oracle/rounds/{round_id}/shap-report", response_model=ShapReportResponse)
def round_shap_report(round_id: int, top_k: int = 3) -> ShapReportResponse:
    r = _require_round(round_id)
    if r.fitted_model is None:
        raise HTTPException(404, "no fitted model yet -- has run-shapley been called for this round?")
    report = shap_report(r.fitted_model, r.validation_X, top_k=top_k)
    return ShapReportResponse(**report)


@app.post("/contributors/upload-dataset", response_model=UploadDatasetResponse)
def upload_dataset(req: ContributorData) -> UploadDatasetResponse:
    """Pins the dataset to IPFS and returns what the contributor then submits
    to ContributorRegistry.registerContributor(datasetHash, ipfsCID) on-chain."""
    if not ipfs_client.is_reachable():
        raise HTTPException(503, f"no local IPFS daemon reachable at {ipfs_client.api_url}")
    raw = canonical_dataset_bytes(req.X, req.y)
    cid = ipfs_client.add_bytes(raw)
    return UploadDatasetResponse(ipfs_cid=cid, dataset_hash=_hex(dataset_hash(raw)))


@app.post("/oracle/rounds/{round_id}/finalize-distribution", response_model=FinalizeDistributionResponse)
def finalize_distribution(round_id: int, req: FinalizeDistributionRequest) -> FinalizeDistributionResponse:
    auth.require_operator("finalize-distribution", round_id, req.operator_signature)
    """Converts Shapley values into proportional reward amounts and builds
    the Merkle tree MerkleDistributor.postDistribution commits on-chain."""
    r = _require_round(round_id)
    if r.shapley_values is None or r.contributor_addresses is None:
        raise HTTPException(404, "no Shapley values with contributor addresses yet for this round")

    amounts_list = compute_reward_amounts(r.shapley_values, int(req.total_reward_wei))
    amounts = dict(zip(r.contributor_addresses, amounts_list))

    root, addresses, leaves = build_reward_tree(amounts)
    r.reward_root = root
    r.reward_amounts = amounts
    r.reward_leaves = leaves

    return FinalizeDistributionResponse(reward_root=_hex(root), amounts={a: str(v) for a, v in amounts.items()})


@app.get("/oracle/rounds/{round_id}/claim-proof/{address}", response_model=ClaimProofResponse)
def claim_proof(round_id: int, address: str) -> ClaimProofResponse:
    r = _require_round(round_id)
    if r.reward_root is None:
        raise HTTPException(404, "distribution not finalized yet for this round")
    try:
        checksum = Web3.to_checksum_address(address)
    except ValueError:
        raise HTTPException(400, f"{address!r} is not a valid Ethereum address")
    if checksum not in r.reward_amounts:
        raise HTTPException(404, "address has no reward in this round's distribution")

    proof = reward_proof(list(r.reward_amounts.keys()), r.reward_leaves, checksum)
    return ClaimProofResponse(
        address=checksum,
        amount=str(r.reward_amounts[checksum]),
        merkle_proof=[_hex(p) for p in proof],
    )


@app.post("/oracle/rounds/{round_id}/lock-shares", response_model=LockSharesResponse)
def lock_shares(
    round_id: int,
    require_chain: bool = True,
    tolerance_bps: float = DEFAULT_TOLERANCE_BPS,
    operator_signature: Optional[str] = None,
) -> LockSharesResponse:
    """Returns the (contributors, shareBps) the operator posts to
    ModelMarketplace.postShares, which locks this round's split permanently.

    Gated on dispute outcomes read from the chain, not supplied by the caller.
    A provider dispute that the challenger won proves this round's traversal was
    contradicted on-chain; it does not say what the correct value is. So the
    round is not patched with a guess, it is refused: recompute and re-post.
    """
    auth.require_operator("lock-shares", round_id, operator_signature)
    r = _require_round(round_id)
    if r.shapley_values is None or r.contributor_addresses is None:
        raise HTTPException(404, "no Shapley values with contributor addresses yet for this round")
    if r.eval_trace_root is None:
        raise HTTPException(409, "round has no evaluation trace root to check disputes against")

    # Precision gate (PROTOCOL.md s9b). A split computed at too small a K is
    # arbitrary within hundreds of basis points, and because every such run is
    # honest and reproducible, no dispute will ever catch it. Locking is
    # permanent, so the refusal belongs here rather than after the fact.
    n = len(r.contributor_addresses)
    k_rounds = len(r.tuple_hashes) // n if r.tuple_hashes and n else 0
    if k_rounds <= 0:
        raise HTTPException(409, "round has no evaluation trace, so its K cannot be established")
    gap = estimated_bps_gap(k_rounds)
    if gap > tolerance_bps:
        raise HTTPException(
            409,
            f"round {round_id} was computed at K={k_rounds}, whose expected worst-contributor "
            f"share gap is about {gap:.0f} bps, over the {tolerance_bps:.0f} bps tolerance. "
            f"Recompute at K>={minimum_k_for(tolerance_bps)}, or pass a higher tolerance_bps "
            "to lock a split this imprecise deliberately.",
        )

    if require_chain and not r.from_chain:
        raise HTTPException(
            409,
            f"round {round_id} was valued from caller-supplied inputs, not the on-chain seed and "
            "registrations. Recompute with use_registered_set=true.",
        )

    chain_checked = False
    try:
        won = chain.won_disputes_against(r.eval_trace_root, kind=chain.PROVIDER)
        chain_checked = True
        if won:
            raise HTTPException(
                409,
                f"round {round_id} lost provider dispute(s) {won}: its posted computation was "
                "contradicted on-chain. Recompute and re-post the round; shares cannot lock on a "
                "result proven wrong.",
            )
    except chain.ChainUnavailable as e:
        if require_chain:
            raise HTTPException(
                503,
                f"cannot verify dispute outcomes ({e}). Pass require_chain=false to lock shares "
                "without the check, which is only safe when no dispute game is deployed.",
            )

    try:
        addresses, bps = share_bps_by_address(r.contributor_addresses, r.shapley_values)
    except ValueError as e:
        raise HTTPException(409, str(e))

    r.share_bps = dict(zip(addresses, bps))

    return LockSharesResponse(
        round_id=round_id,
        contributors=addresses,
        share_bps=bps,
        total_bps=sum(bps),
        chain_checked=chain_checked,
        k_rounds=k_rounds,
        estimated_bps_gap=round(gap, 1),
    )


@app.get("/oracle/rounds/{round_id}/contributor-set", response_model=ContributorSetResponse)
def contributor_set(round_id: int) -> ContributorSetResponse:
    """Who this round actually values, assembled server-side (PROTOCOL.md s6).

    A contribution that scored at or above the auto-carry bar enters every later
    round with no action from its owner, which is the whole point of
    carry-forward: good data should not have to re-apply. Contributions screened
    into this round directly are included too, and screening already locked their
    score, so both kinds arrive through the same ledger.

    Server-assembled on purpose. If a caller could hand over the contributor set,
    the screening gate and the quality bar in front of it would be decorative.
    """
    _require_round(round_id)
    records = contributors_at_or_above(AUTO_CARRY_BAR)

    return ContributorSetResponse(
        round_id=round_id,
        auto_carry_bar=AUTO_CARRY_BAR,
        contributors=[
            AssembledContributor(
                address=rec.address,
                quality_score=rec.quality_score,
                earned_in_round=rec.earned_in_round,
                carried_forward=rec.earned_in_round != round_id,
            )
            for rec in records
        ],
    )
