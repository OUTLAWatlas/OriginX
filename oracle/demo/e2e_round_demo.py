"""A whole round, end to end, against a live local chain.

Every step money depends on, in order, with nobody trusted for a number the
chain can derive itself:

    open -> screen -> stake -> admit -> close -> seed -> value -> commit totals
         -> propose -> challenge window -> lock the split -> buy -> settle -> claim

The oracle runs in-process (FastAPI's TestClient), so this needs no uvicorn --
only the chain and a deployment.

Prereqs: `npx hardhat node` and `npx hardhat run scripts/deploy.js --network
localhost` in contracts/. Redeploy before each run: the oracle numbers its
rounds from 1 and a round cannot be opened twice on the same registry.
Run:     python oracle/demo/e2e_round_demo.py
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

import numpy as np
from web3 import Web3

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

os.environ.setdefault("ORACLE_STATE", "")  # a fresh round ledger every run
os.environ.setdefault("ORACLE_DATASET_KEY", "demo-only-key")

from fastapi.testclient import TestClient  # noqa: E402
from xgboost import XGBClassifier  # noqa: E402

import main as oracle_main  # noqa: E402
from shapley.verifiable import MAX_DEPTH  # noqa: E402

CONTRACTS = Path(__file__).resolve().parents[2] / "contracts"
RPC_URL = os.environ.get("ORACLE_RPC_URL", "http://127.0.0.1:8545")
N = 3
# The oracle refuses to lock a split it computed too imprecisely to mean
# anything; at three contributors that bites below about K=92.
K_ROUNDS = 96
STAKE_ETH = 0.1


def log(msg: str) -> None:
    print(f"-- {msg}")


def artifact(name: str) -> dict:
    root = CONTRACTS / "artifacts" / "contracts"
    for path in (root / f"{name}.sol" / f"{name}.json", root / "mocks" / f"{name}.sol" / f"{name}.json"):
        if path.exists():
            return json.loads(path.read_text())
    raise SystemExit(f"no artifact for {name} -- run `npx hardhat compile` in contracts/")


def send(call, sender, **tx):
    return call.w3.eth.wait_for_transaction_receipt(call.transact({"from": sender, **tx}))


def operator_signature(w3: Web3, operator: str, action: str, round_id: int) -> str:
    return w3.eth.sign(
        operator, text=f"OriginX operator\naction: {action}\nround: {round_id}"
    ).hex()


def contributor_signature(w3: Web3, who: str, message: str) -> str:
    """The oracle states the message; signing anything else would just fail."""
    return w3.eth.sign(who, text=message).hex()


def datasets(n: int):
    """Deliberately unequal: contributor 2's labels are the noisiest, so the
    split should not come out even."""
    rng = np.random.default_rng(7)
    out = []
    for i in range(n):
        X = rng.normal(size=(40, 2))
        y = (X[:, 0] + X[:, 1] + rng.normal(scale=i * 0.5, size=40) > 0).astype(int)
        out.append((X.tolist(), y.tolist()))
    val_X = rng.normal(size=(60, 2))
    val_y = (val_X[:, 0] + val_X[:, 1] > 0).astype(int)
    return out, val_X.tolist(), val_y.tolist()


def ok(resp, what: str):
    if resp.status_code >= 400:
        raise SystemExit(f"oracle refused {what}: {resp.status_code} {resp.text}")
    return resp.json()


def main() -> None:
    w3 = Web3(Web3.HTTPProvider(RPC_URL))
    if not w3.is_connected():
        raise SystemExit(f"no chain at {RPC_URL} -- run `npx hardhat node` in contracts/")
    addresses = json.loads((CONTRACTS / "deployments" / "localhost.json").read_text())

    operator = w3.eth.accounts[0]
    buyer = w3.eth.accounts[2]
    people = [w3.eth.accounts[3 + i] for i in range(N)]

    def at(name: str, key: str | None = None):
        return w3.eth.contract(address=addresses[key or name], abi=artifact(name)["abi"])

    registry, models = at("ContributorRegistry"), at("ModelRegistry")
    market, token = at("ModelMarketplace"), at("TestToken", "RewardToken")
    client = TestClient(oracle_main.app)

    # ---- 1. The model and the validation set, committed before any data ----
    sets, val_X, val_y = datasets(N)
    model_params = dict(n_estimators=4, max_depth=2, learning_rate=0.5)
    # The round's model is the one trained on everything offered to it.
    all_X = [row for X, _ in sets for row in X]
    all_y = [label for _, y in sets for label in y]
    booster = XGBClassifier(**model_params).fit(np.array(all_X), np.array(all_y))
    trees = [json.loads(t) for t in booster.get_booster().get_dump(dump_format="json")]
    committed = ok(
        client.post(
            "/oracle/commit-model",
            json={
                "trees": trees,
                "max_depth": MAX_DEPTH,
                "operator_signature": operator_signature(w3, operator, "commit-model", 0),
            },
        ),
        "commit-model",
    )
    round_id = committed["round_id"]
    trained = committed
    log(f"oracle round {round_id}: model committed ({committed['n_trees']} trees)")
    ok(
        client.post(
            f"/oracle/rounds/{round_id}/commit-validation-set",
            json={
                "validation_X": val_X,
                "validation_y": val_y,
                "operator_signature": operator_signature(w3, operator, "commit-validation-set", round_id),
            },
        ),
        "commit-validation-set",
    )
    send(registry.functions.openRound(round_id), operator)
    send(models.functions.commitModel(round_id, trained["model_root"], trained["n_trees"], 6), operator)
    log("round open on-chain, model root and validation set committed")

    # ---- 2. Screen, stake, admit. The chain's admission order is canonical ----
    for i, (X, y) in enumerate(sets):
        who = people[i]
        dataset = {"X": X, "y": y, "address": who}
        challenge = ok(
            client.post(f"/oracle/rounds/{round_id}/screening-challenge", json=dataset),
            "screening-challenge",
        )
        signature = contributor_signature(w3, who, challenge["message"])
        result = ok(
            client.post(
                f"/oracle/rounds/{round_id}/screen",
                json={"new_dataset": dataset, "threshold": 0.0, "signature": signature},
            ),
            "screen",
        )
        if not result["approved"]:
            log(f"   contributor {i} rejected ({result['marginal_auc']:.4f} marginal); skipping")
            continue
        admission = result["admission"]
        send(
            registry.functions.registerContributor(round_id, challenge["dataset_hash"], f"demo-cid-{i}"),
            who,
            value=w3.to_wei(STAKE_ETH, "ether"),
        )
        send(
            registry.functions.admitContributor(
                round_id, who, admission["score"], admission["admission_trace_root"]
            ),
            operator,
        )
        log(f"   contributor {i} admitted at score {admission['score'] / 1e6:.4f}")

    send(registry.functions.closeRegistration(round_id), operator)
    w3.provider.make_request("hardhat_mine", ["0x3"])
    send(registry.functions.revealSeed(round_id), operator)
    seed = Web3.to_hex(registry.functions.seed(round_id).call())
    log(f"registration closed, seed revealed: {seed[:12]}..")

    # ---- 3. Value the round with the chain's own seed and contributor set ----
    valued = ok(
        client.post(
            f"/oracle/rounds/{round_id}/run-shapley",
            json={
                "k_rounds": K_ROUNDS,
                "use_registered_set": True,
                "model_params": model_params,
                "operator_signature": operator_signature(w3, operator, "run-shapley", round_id),
            },
        ),
        "run-shapley",
    )
    totals = ok(client.get(f"/oracle/rounds/{round_id}"), "round status")["marginal_totals"]
    log(f"valued over {K_ROUNDS} permutations: shapley={[round(v, 4) for v in valued['shapley_values']]}")
    send(models.functions.commitTotals(round_id, totals), operator)
    log(f"payout totals committed on-chain: {totals}")

    # ---- 4. Lock the split. The operator names no percentages ----
    trace_root = valued["eval_trace_root"]
    send(market.functions.proposeResult(round_id, trace_root), operator)
    window = market.functions.CHALLENGE_WINDOW().call()
    w3.provider.make_request("evm_increaseTime", [window + 1])
    w3.provider.make_request("evm_mine", [])
    locked = ok(
        client.post(
            f"/oracle/rounds/{round_id}/lock-shares"
            f"?require_chain=true&operator_signature={operator_signature(w3, operator, 'lock-shares', round_id)}"
        ),
        "lock-shares",
    )
    who, bps = market.functions.derivedShares(round_id).call()
    send(market.functions.postShares(round_id, trace_root), operator)
    log(f"split locked: {sum(bps)} bps over {len(who)} contributors")
    for a, b in zip(who, bps):
        log(f"   {a[:10]}.. {b} bps")
    # The chain derived these; the oracle computed its own from the same totals.
    assert bps == locked["share_bps"], f"chain {bps} != oracle {locked['share_bps']}"
    assert sum(bps) == 10_000, f"shares do not sum to 100%: {sum(bps)}"
    log("self-check: the chain's split matches the oracle's, and sums to 100%")

    # ---- 5. A purchase, held, settled, and claimed by its shareholders ----
    price = w3.to_wei(100, "ether")
    send(token.functions.transfer(buyer, price), operator)
    send(token.functions.approve(addresses["ModelMarketplace"], price), buyer)
    send(market.functions.purchaseAccess(round_id, price), buyer)
    purchase_id = market.functions.purchaseCount().call()
    hold = market.functions.PURCHASE_HOLD().call()
    w3.provider.make_request("evm_increaseTime", [hold + 1])
    w3.provider.make_request("evm_mine", [])
    send(market.functions.settlePurchase(purchase_id), buyer)
    log(f"purchase {purchase_id} settled: 100 TRT released to the round")

    claimed = 0
    for a in who:
        owed = market.functions.claimable(a).call()
        if owed == 0:
            continue
        send(market.functions.claim(), a)
        claimed += owed
        log(f"   {a[:10]}.. claimed {w3.from_wei(owed, 'ether')} TRT")
    # Only the apportionment remainder may stay behind, under one wei per share.
    assert price - claimed < len(who), f"{price - claimed} wei unaccounted for"
    log("self-check: every token the buyer paid reached a contributor")
    log("ROUND COMPLETE")


if __name__ == "__main__":
    main()
