"""M4: the actual end-to-end demo.

Trains a tiny real XGBoost model, runs real committed-seed TMC-Shapley,
builds the real Merkle traces, deploys the contracts to a live local
Hardhat node, and resolves a dispute through the full two-level bisection --
honestly, or with a lie for the chain to catch:
  --corrupt        a false prediction, caught by replaying one tree
  --corrupt-score  a false score, caught by recomputing it from the predictions

Prereq: `npx hardhat node` running in contracts/ (chain id 31337, port 8545).
Run:    python oracle/demo/e2e_dispute_demo.py [--corrupt | --corrupt-score]
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

import numpy as np
from web3 import Web3

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))  # so `shapley.*` / `merkle.*` import

from eth_abi import encode

from merkle.eval_trace_tree import build_eval_trace_tree, eval_trace_proof, tuple_hash
from merkle.partial_sum_tree import build_partial_sum_tree, partial_sum_proof
from shapley.tmc_shapley import get_permutation, tmc_shapley
from shapley.tree_serializer import model_tree_proof, serialize_tree_to_calldata
from shapley.verifiable import VerifiableUtility, auc_score, commit_validation, running_sums

CONTRACTS_DIR = Path(__file__).resolve().parents[2] / "contracts"
RPC_URL = os.environ.get("ORACLE_RPC_URL", "http://127.0.0.1:8545")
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


def open_round_and_reveal_seed(w3: Web3, operator: str, n: int) -> tuple:
    """A real round on-chain: registered, admitted, closed, then seeded.

    The dispute game reads the seed and the contributor set from the registry
    and checks that a revealed step sits where that seed puts it, so the demo
    cannot make up a seed of its own.
    """
    registry = deploy(w3, operator, load_artifact("ContributorRegistry"), operator)
    send(registry.functions.openRound(ROUND_ID), operator)
    stake = w3.to_wei(0.1, "ether")
    for i in range(n):
        who = w3.eth.accounts[3 + i]
        digest = Web3.keccak(text=f"demo dataset {i}")
        send(registry.functions.registerContributor(ROUND_ID, digest, f"demo-cid-{i}"), who, value=stake)
        # The chain enforces the quality bar; the operator attests to the score.
        send(
            registry.functions.admitContributor(ROUND_ID, who, 900_000, Web3.keccak(text=f"demo admission {i}")),
            operator,
        )
    send(registry.functions.closeRegistration(ROUND_ID), operator)
    w3.provider.make_request("hardhat_mine", ["0x3"])
    send(registry.functions.revealSeed(ROUND_ID), operator)
    seed = registry.functions.seed(ROUND_ID).call()
    return registry, Web3.to_hex(seed)


def bisect(dispute_game, dispute_id: int, lo: int, hi: int, step_fn) -> int:
    """Always contests the left half -- deterministic for a repeatable demo,
    not a simulation of two independently-diverging oracle computations."""
    while hi - lo > 1:
        mid = (lo + hi) // 2
        step_fn(mid)
        hi = mid
        log(f"   bisect: narrowed to [{lo}, {hi})")
    return lo


def send(call, sender, **tx):
    receipt = call.transact({"from": sender, **tx})
    return call.w3.eth.wait_for_transaction_receipt(receipt)


def main() -> None:
    parser = argparse.ArgumentParser()
    lie = parser.add_mutually_exclusive_group()
    lie.add_argument("--corrupt", action="store_true", help="oracle commits a false prediction")
    lie.add_argument("--corrupt-score", action="store_true", help="oracle claims a false score")
    args = parser.parse_args()

    w3 = Web3(Web3.HTTPProvider(RPC_URL))
    if not w3.is_connected():
        raise SystemExit(f"Can't reach a Hardhat node at {RPC_URL} -- run `npx hardhat node` in contracts/ first.")

    operator, challenger = w3.eth.accounts[0], w3.eth.accounts[1]
    oracle = operator  # DisputeGame only lets the operator answer a dispute
    log(f"connected to {RPC_URL} | oracle={oracle[:10]}.. challenger={challenger[:10]}..")

    # ---- 1. A real round, so the seed is the chain's and not the demo's ----
    contributor_registry, seed_hex = open_round_and_reveal_seed(w3, operator, N_CONTRIBUTORS)
    log(f"round {ROUND_ID} closed and seeded on-chain: {seed_hex[:12]}..")

    # ---- 2. Real committed-seed TMC-Shapley, keeping what each step commits ----
    datasets, val_X, val_y = build_synthetic_contributors(N_CONTRIBUTORS)
    validation = commit_validation(val_X, val_y)
    utility = VerifiableUtility(datasets, validation, dict(n_estimators=4, max_depth=2, learning_rate=0.5))
    shapley_values = tmc_shapley(seed_hex, N_CONTRIBUTORS, utility, k_rounds=K_ROUNDS, empty_value=0.5)
    log(f"committed-seed TMC-Shapley (K={K_ROUNDS}): {[round(v, 4) for v in shapley_values]}")

    steps, records = [], []
    for k in range(K_ROUNDS):
        perm = get_permutation(seed_hex, k, N_CONTRIBUTORS)
        for pos, idx in enumerate(perm):
            rec = utility.record(perm[: pos + 1])
            steps.append((k, pos, idx, rec.score, rec.model_root, len(rec.trees), rec.predictions_hash))
            records.append(rec)

    # The demo challenger always bisects left, so step 0 is the one disputed.
    disputed = records[0]
    predictions = list(disputed.predictions)
    point = 0
    if args.corrupt:
        # A false prediction, with a score consistent with it, so only replaying
        # the model can expose it.
        predictions[point] += 999_999
        k, pos, idx, _, root, n_trees, _ = steps[0]
        predictions_hash = Web3.keccak(encode(["int256[]"], [predictions]))
        steps[0] = (k, pos, idx, auc_score(predictions, validation.labels), root, n_trees, predictions_hash)
        log(f"--corrupt: oracle commits a false prediction for point {point}")
    if args.corrupt_score:
        k, pos, idx, score, root, n_trees, predictions_hash = steps[0]
        steps[0] = (k, pos, idx, score + 1000, root, n_trees, predictions_hash)
        log(f"--corrupt-score: oracle claims score {score + 1000}, the predictions give {score}")

    tuple_hashes = [tuple_hash(*s) for s in steps]
    eval_root = build_eval_trace_tree(tuple_hashes)
    log(f"eval trace: {len(steps)} steps, each committing its model and predictions")

    # ---- 3. Deploy, commit the validation set, open a dispute ----
    registry = deploy(w3, operator, load_artifact("ModelRegistry"), operator)
    send(registry.functions.commitValidationSet(ROUND_ID, validation.commitment), operator)
    game = deploy(
        w3, operator, load_artifact("DisputeGame"), registry.address, contributor_registry.address, operator
    )

    min_bond = w3.to_wei(MIN_BOND_ETH, "ether")
    # kind 0 = PROVIDER, subject unused outside a shares dispute
    send(game.functions.initiateDispute(ROUND_ID, eval_root, len(steps), 0, 0), challenger, value=min_bond)
    send(game.functions.respondToDispute(1), oracle, value=min_bond)
    log("dispute #1 opened; oracle responded")

    def finish(receipt, expected):
        resolved = game.events.DisputeResolved().process_receipt(receipt)[0]["args"]
        log(f'RESOLVED: winner={resolved["winner"]} reason="{resolved["reason"]}" gas_used={receipt.gasUsed}')
        assert resolved["winner"] == expected, "demo self-check failed: unexpected winner"
        log("self-check passed: dispute resolved to the expected party")

    # ---- 4. Level 1: bisect the trace ----
    step_index = bisect(
        game,
        1,
        0,
        len(steps),
        lambda mid: send(
            game.functions.bisectL1(1, mid, tuple_hashes[mid], eval_trace_proof(tuple_hashes, mid), True), challenger
        ),
    )
    log(f"L1 converged on step {step_index}")

    # ---- 5. Reveal: the chain recomputes the score ----
    receipt = send(
        game.functions.revealStep(
            1,
            steps[0],
            predictions,
            validation.input_hashes,
            validation.labels,
            eval_trace_proof(tuple_hashes, 0),
        ),
        oracle,
    )
    log(f"step revealed ({receipt.gasUsed} gas)")
    if args.corrupt_score:
        finish(receipt, challenger)
        return

    # ---- 6. Challenge one prediction, commit the running sums ----
    send(game.functions.challengePoint(1, point, predictions, validation.input_hashes, validation.labels), challenger)
    sums = running_sums(disputed.trees, validation.points_fixed[point])
    if args.corrupt:
        sums[-1] = predictions[point]  # the lie has to appear somewhere in the sums
    send(
        game.functions.commitL2(1, build_partial_sum_tree(sums), partial_sum_proof(sums, len(sums) - 1)),
        oracle,
    )

    # ---- 7. Level 2: bisect the trees. The lie sits in the last one ----
    lo, hi = 0, len(sums)
    while hi - lo > 1:
        mid = (lo + hi) // 2
        left = not args.corrupt
        send(game.functions.bisectL2(1, mid, sums[mid - 1], partial_sum_proof(sums, mid - 1), left), challenger)
        lo, hi = (lo, mid) if left else (mid, hi)
    log(f"L2 converged on tree index {lo}")

    # ---- 8. Terminal step: replay exactly one tree on-chain ----
    receipt = send(
        game.functions.submitTreeProof(
            1,
            serialize_tree_to_calldata(disputed.trees[lo]),
            model_tree_proof(disputed.tree_hashes, lo),
            validation.inputs[point],
            sums[lo - 1] if lo else 0,
            partial_sum_proof(sums, lo - 1) if lo else [],
            sums[lo],
            partial_sum_proof(sums, lo),
        ),
        oracle,
    )
    finish(receipt, challenger if args.corrupt else oracle)


if __name__ == "__main__":
    main()
