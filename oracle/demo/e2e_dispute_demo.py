"""M4: the actual end-to-end demo.

Trains a tiny real XGBoost model, runs real committed-seed TMC-Shapley,
builds the real Merkle traces, deploys the contracts to a live local
Hardhat node, and resolves a dispute through the full two-level bisection --
honestly, or with --corrupt to watch the challenger catch a lie.

Prereq: `npx hardhat node` running in contracts/ (chain id 31337, port 8545).
Run:    python oracle/demo/e2e_dispute_demo.py [--corrupt]
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np
from web3 import Web3

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))  # so `shapley.*` / `merkle.*` import

from merkle.eval_trace_tree import build_eval_trace_tree, eval_trace_proof, tuple_hash
from merkle.partial_sum_tree import build_partial_sum_tree, partial_sum_proof
from shapley.tmc_shapley import get_permutation, make_xgboost_utility, seed_to_int, tmc_shapley
from shapley.tree_serializer import (
    build_model_tree,
    encode_input_x,
    evaluate_tree_fixed_point,
    model_tree_proof,
    serialize_tree_to_calldata,
)

CONTRACTS_DIR = Path(__file__).resolve().parents[2] / "contracts"
RPC_URL = "http://127.0.0.1:8545"
SEED_HEX = "0x" + "cd" * 32
K_ROUNDS = 6
N_CONTRIBUTORS = 3
MIN_BOND_ETH = 0.01
ROUND_ID = 1


def log(msg: str) -> None:
    print(f"-- {msg}")


def load_artifact(name: str) -> dict:
    path = CONTRACTS_DIR / "artifacts" / "contracts" / f"{name}.sol" / f"{name}.json"
    if not path.exists():
        raise SystemExit(f"Missing {path} -- run `npx hardhat compile` in contracts/ first.")
    return json.loads(path.read_text())


def deploy(w3: Web3, account: str, artifact: dict, *args):
    contract = w3.eth.contract(abi=artifact["abi"], bytecode=artifact["bytecode"])
    tx_hash = contract.constructor(*args).transact({"from": account})
    receipt = w3.eth.wait_for_transaction_receipt(tx_hash)
    return w3.eth.contract(address=receipt.contractAddress, abi=artifact["abi"])


def build_synthetic_contributors(n: int):
    rng = np.random.default_rng(0)
    datasets = []
    for i in range(n):
        X = rng.normal(size=(30, 2))
        y = (X[:, 0] + X[:, 1] + rng.normal(scale=i * 0.4, size=30) > 0).astype(int)
        datasets.append((X, y))
    val_X = rng.normal(size=(40, 2))
    val_y = (val_X[:, 0] + val_X[:, 1] > 0).astype(int)
    return datasets, val_X, val_y


def bisect(dispute_game, dispute_id: int, lo: int, hi: int, step_fn) -> int:
    """Always contests the left half -- deterministic for a repeatable demo,
    not a simulation of two independently-diverging oracle computations."""
    while hi - lo > 1:
        mid = (lo + hi) // 2
        step_fn(mid)
        hi = mid
        log(f"   bisect: narrowed to [{lo}, {hi})")
    return lo


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--corrupt", action="store_true", help="oracle lies about the isolated tree's output")
    args = parser.parse_args()

    w3 = Web3(Web3.HTTPProvider(RPC_URL))
    if not w3.is_connected():
        raise SystemExit(f"Can't reach a Hardhat node at {RPC_URL} -- run `npx hardhat node` in contracts/ first.")

    operator, challenger = w3.eth.accounts[0], w3.eth.accounts[1]
    oracle = operator  # DisputeGame only lets the operator answer a dispute
    log(f"connected to {RPC_URL} | operator={operator[:10]}.. challenger={challenger[:10]}.. oracle={oracle[:10]}..")

    # ---- 1. Train a tiny real XGBoost model on synthetic contributor data ----
    from xgboost import XGBClassifier

    datasets, val_X, val_y = build_synthetic_contributors(N_CONTRIBUTORS)
    model_params = dict(n_estimators=2, max_depth=2, learning_rate=0.5)
    model = XGBClassifier(**model_params, verbosity=0)
    model.fit(np.vstack([d[0] for d in datasets]), np.concatenate([d[1] for d in datasets]))
    tree_dumps = [json.loads(t) for t in model.get_booster().get_dump(dump_format="json")]
    log(f"trained a real {len(tree_dumps)}-tree XGBoost model on {N_CONTRIBUTORS} synthetic contributors")

    # ---- 2. Serialize + commit the model on-chain ----
    model_root, tree_hashes = build_model_tree(tree_dumps)
    model_registry = deploy(w3, operator, load_artifact("ModelRegistry"), operator)
    model_registry.functions.commitModel(ROUND_ID, model_root, len(tree_dumps), 6).transact({"from": operator})
    log(f"ModelRegistry @ {model_registry.address}: committed {len(tree_dumps)}-tree model root")

    dispute_game = deploy(w3, operator, load_artifact("DisputeGame"), model_registry.address, operator)
    log(f"DisputeGame @ {dispute_game.address}")

    # ---- 3. Real committed-seed TMC-Shapley + its evaluation trace ----
    utility = make_xgboost_utility(datasets, val_X, val_y, model_params)
    shapley_values = tmc_shapley(SEED_HEX, N_CONTRIBUTORS, utility, k_rounds=K_ROUNDS)
    log(f"committed-seed TMC-Shapley (K={K_ROUNDS}, seed={SEED_HEX[:10]}..): {[round(v, 4) for v in shapley_values]}")

    seed_int = seed_to_int(SEED_HEX)
    tuple_hashes = []
    for k in range(K_ROUNDS):
        perm = get_permutation(seed_int, k, N_CONTRIBUTORS)
        running, v_prev = [], 0.5
        for pos, idx in enumerate(perm):
            running.append(idx)
            v_curr = utility(running)
            tuple_hashes.append(tuple_hash(k, pos, idx, v_curr, v_prev, v_curr - v_prev))
            v_prev = v_curr
    eval_root = build_eval_trace_tree(tuple_hashes)
    log(f"eval trace: {len(tuple_hashes)} steps, root={eval_root.hex()[:10]}..")

    # ---- 4. Real per-tree outputs for one validation point ----
    val_point = val_X[0]
    val_point_fixed = [int(round(float(v) * 10_000)) for v in val_point]
    tree_outputs_fixed = [evaluate_tree_fixed_point(t, val_point_fixed) for t in tree_dumps]
    # What the oracle commits. A lying oracle has to lie here: the terminal proof
    # only accepts the committed value. Tree 0 is where the left-only bisection ends.
    committed_outputs = list(tree_outputs_fixed)
    if args.corrupt:
        committed_outputs[0] += 999_999
    partial_sum_root = build_partial_sum_tree(committed_outputs)
    input_x = encode_input_x([float(v) for v in val_point])
    log(f"real per-tree outputs for the disputed validation point: {tree_outputs_fixed}")

    # ---- 5. Initiate + walk the dispute ----
    min_bond = w3.to_wei(MIN_BOND_ETH, "ether")
    total_steps = len(tuple_hashes)
    dispute_game.functions.initiateDispute(ROUND_ID, eval_root, total_steps, 0).transact(  # 0 = PROVIDER
        {"from": challenger, "value": min_bond}
    )
    dispute_id = 1
    dispute_game.functions.respondToDispute(dispute_id).transact({"from": oracle, "value": min_bond})
    log(f"dispute #{dispute_id} initiated over {total_steps} eval steps; oracle responded")

    log("Level 1 -- bisecting the evaluation trace:")
    l1_step = bisect(
        dispute_game,
        dispute_id,
        0,
        total_steps,
        lambda mid: dispute_game.functions.bisectL1(
            dispute_id, mid, tuple_hashes[mid], eval_trace_proof(tuple_hashes, mid), True
        ).transact({"from": challenger}),
    )
    log(f"L1 converged on step {l1_step}")

    dispute_game.functions.commitL2(dispute_id, partial_sum_root, Web3.keccak(input_x)).transact({"from": oracle})

    log("Level 2 -- bisecting the model's partial sums:")
    isolated_tree = bisect(
        dispute_game,
        dispute_id,
        0,
        len(tree_dumps),
        lambda mid: dispute_game.functions.bisectL2(
            dispute_id, mid, committed_outputs[mid], partial_sum_proof(committed_outputs, mid), True
        ).transact({"from": challenger}),
    )
    log(f"L2 converged on tree index {isolated_tree}")

    # ---- 6. Terminal step: replay exactly one tree on-chain ----
    tree_calldata = serialize_tree_to_calldata(tree_dumps[isolated_tree])
    model_proof = model_tree_proof(tree_hashes, isolated_tree)
    real_value = tree_outputs_fixed[isolated_tree]
    claimed = committed_outputs[isolated_tree]
    if args.corrupt:
        log(f"--corrupt: oracle committed tree {isolated_tree} outputs {claimed}, but it really outputs {real_value}")

    tx = dispute_game.functions.submitTreeProof(
        dispute_id, tree_calldata, model_proof, input_x, claimed, partial_sum_proof(committed_outputs, isolated_tree)
    ).transact({"from": oracle})
    receipt = w3.eth.wait_for_transaction_receipt(tx)
    resolved = dispute_game.events.DisputeResolved().process_receipt(receipt)[0]["args"]
    log(f'RESOLVED: winner={resolved["winner"]} reason="{resolved["reason"]}" gas_used={receipt.gasUsed}')

    expected_winner = challenger if args.corrupt else oracle
    assert resolved["winner"] == expected_winner, "demo self-check failed: unexpected winner"
    log("self-check passed: dispute resolved to the expected party")


if __name__ == "__main__":
    main()
