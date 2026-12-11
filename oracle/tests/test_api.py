"""M5 check: drive the oracle API exactly like a DisputeInterface would --
commit a model, run Shapley over HTTP, then fetch each proof type and
verify it independently with the same merkle_utils M3 already tests.
"""

import json

import numpy as np
import pytest
from eth_abi import encode
from fastapi.testclient import TestClient
from web3 import Web3
from xgboost import XGBClassifier

import chain
import store
from main import app
from merkle.eval_trace_tree import tuple_hash
from shapley.verifiable import auc_score

client = TestClient(app)


@pytest.fixture(autouse=True)
def _reset_store():
    store.reset()
    yield


def _verify_proof(leaf: bytes, proof: list, root: bytes) -> bool:
    computed = leaf
    for sibling in proof:
        lo, hi = (computed, sibling) if computed <= sibling else (sibling, computed)
        computed = Web3.keccak(lo + hi)
    return computed == root


def _h(hex_str: str) -> bytes:
    return bytes.fromhex(hex_str[2:])


# Every screening must name an address; conftest disables signature checking.
# Distinct addresses where the test screens several datasets: one address
# submitting repeatedly would carry its own score forward and raise its own bar.
CONTRIBUTORS = [
    "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
    "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC",
    "0x90F79bf6EB2c4f870365E785982E1f101E93b906",
    "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65",
    "0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc",
    "0x976EA74026E726554dB657fA54763abd0C3a0aa9",
]
CONTRIBUTOR = CONTRIBUTORS[0]


def test_full_dispute_proof_flow_over_http():
    rng = np.random.default_rng(1)
    n = 3
    contributors = []
    for i in range(n):
        X = rng.normal(size=(25, 2))
        y = (X[:, 0] + X[:, 1] + rng.normal(scale=i * 0.4, size=25) > 0).astype(int)
        contributors.append({"X": X.tolist(), "y": y.tolist()})
    val_X = rng.normal(size=(30, 2)).tolist()
    val_y = (np.array(val_X)[:, 0] + np.array(val_X)[:, 1] > 0).astype(int).tolist()

    model_params = {"n_estimators": 2, "max_depth": 2, "learning_rate": 0.5}
    model = XGBClassifier(**model_params, verbosity=0)
    model.fit(np.array([row for c in contributors for row in c["X"]]), np.array([v for c in contributors for v in c["y"]]))
    tree_dumps = [json.loads(t) for t in model.get_booster().get_dump(dump_format="json")]

    # 1. commit model
    resp = client.post("/oracle/commit-model", json={"trees": tree_dumps, "max_depth": 6})
    assert resp.status_code == 200
    round_id = resp.json()["round_id"]
    assert len(resp.json()["tree_hashes"]) == len(tree_dumps)

    # 2. run shapley
    resp = client.post(
        f"/oracle/rounds/{round_id}/run-shapley",
        json={
            "seed_hex": "0x" + "11" * 32,
            "contributors": contributors,
            "validation_X": val_X,
            "validation_y": val_y,
            "k_rounds": 4,
            "model_params": model_params,
        },
    )
    assert resp.status_code == 200
    body = resp.json()
    assert len(body["shapley_values"]) == n
    n_steps = body["n_steps"]
    eval_root = _h(body["eval_trace_root"])

    # 3. trace-proof for step 0 gives exactly what the chain checks on reveal
    resp = client.get(f"/dispute/rounds/{round_id}/trace-proof/0")
    assert resp.status_code == 200
    tp = resp.json()
    step = tp["step"]
    assert _h(tp["tuple_hash"]) == tuple_hash(
        step["permutation"],
        step["position"],
        step["contributor"],
        step["score"],
        _h(step["modelRoot"]),
        step["nTrees"],
        _h(step["predictionsHash"]),
    )
    assert auc_score(tp["predictions"], _h(tp["labels_hex"])) == step["score"]
    node = Web3.keccak(encode(["uint256", "bytes32"], [0, _h(tp["tuple_hash"])]))
    for sibling in tp["merkle_proof"]:  # ordered pairs; index 0 is always the left child
        node = Web3.keccak(node + _h(sibling))
    assert node == eval_root

    # unknown step -> 404
    assert client.get(f"/dispute/rounds/{round_id}/trace-proof/{n_steps + 5}").status_code == 404

    # 4. the step's running tree sums end at its prediction for that point
    resp = client.get(f"/dispute/rounds/{round_id}/steps/0/points/3")
    assert resp.status_code == 200
    assert len(resp.json()["partial_sums"]) == step["nTrees"]
    assert resp.json()["partial_sums"][-1] == tp["predictions"][3]

    # 5. a tree verifies against the model root that step committed
    resp = client.get(f"/dispute/rounds/{round_id}/steps/0/trees/0")
    assert resp.status_code == 200
    tpar = resp.json()
    tree_hash = Web3.keccak(_h(tpar["tree_params_hex"]))
    assert tree_hash.hex() == tpar["tree_hash"][2:]
    model_leaf = Web3.keccak(encode(["uint256", "bytes32"], [0, tree_hash]))
    assert _verify_proof(model_leaf, [_h(p) for p in tpar["model_merkle_proof"]], _h(step["modelRoot"]))

    # 6. SHAP report is available now that run-shapley has fit the full model
    resp = client.get(f"/oracle/rounds/{round_id}/shap-report")
    assert resp.status_code == 200
    report = resp.json()
    assert len(report["top_features"]) <= 3
    assert set(report["feature_importances"].keys()) == {"f0", "f1"}


def test_shap_report_404s_before_run_shapley():
    resp = client.post("/oracle/commit-model", json={"trees": [{"nodeid": 0, "leaf": 1.0}], "max_depth": 6})
    round_id = resp.json()["round_id"]
    assert client.get(f"/oracle/rounds/{round_id}/shap-report").status_code == 404


def test_screen_is_round_scoped_and_pool_grows_server_side():
    # n=80/100 (not 30/40): a duplicate's marginal AUC is noisy at very small
    # sample sizes even with a clean signal -- see oracle/tests/test_loo_filter.py.
    rng = np.random.default_rng(7)
    resp = client.post("/oracle/commit-model", json={"trees": [{"nodeid": 0, "leaf": 1.0}], "max_depth": 6})
    round_id = resp.json()["round_id"]

    # screening before the validation set is sealed -> 409, not a silent guess
    first = {"X": rng.normal(size=(80, 2)).tolist(), "y": [0, 1] * 40, "address": CONTRIBUTOR}
    assert client.post(f"/oracle/rounds/{round_id}/screen", json={"new_dataset": first}).status_code == 409

    val_X = rng.normal(size=(100, 2))
    val_y = (val_X[:, 0] + val_X[:, 1] > 0).astype(int)
    resp = client.post(
        f"/oracle/rounds/{round_id}/commit-validation-set",
        json={"validation_X": val_X.tolist(), "validation_y": val_y.tolist()},
    )
    assert resp.status_code == 200
    assert resp.json()["n_points"] == 100

    # a client can no longer supply its own "existing pool" or validation set --
    # only new_dataset is accepted; the server grows the pool as each is approved.
    accepted = None
    for who in CONTRIBUTORS[:4]:
        X = rng.normal(size=(80, 2))
        y = (X[:, 0] + X[:, 1] > 0).astype(int)
        resp = client.post(
            f"/oracle/rounds/{round_id}/screen",
            json={"new_dataset": {"X": X.tolist(), "y": y.tolist(), "address": who}, "threshold": 0.005},
        )
        assert resp.status_code == 200
        if resp.json()["approved"]:
            # Resubmitted below by someone else, so the carry-forward bar of the
            # address that earned it does not decide the outcome.
            accepted = {"X": X.tolist(), "y": y.tolist(), "address": CONTRIBUTORS[4]}

    assert accepted is not None  # at least one of four independent draws should pass

    # a duplicate of an already-accepted dataset is now rejected by the
    # server-tracked pool, without the client ever sending that pool itself.
    resp = client.post(f"/oracle/rounds/{round_id}/screen", json={"new_dataset": accepted, "threshold": 0.005})
    assert resp.status_code == 200
    assert resp.json()["approved"] is False
    assert resp.json()["marginal_auc"] < 0.005
    # rejected by redundancy specifically here, not by quality -- same clean
    # signal as every other draw in this test.
    assert resp.json()["redundancy_approved"] is False
    assert resp.json()["quality_approved"] is True


def test_screen_applies_the_stricter_carry_forward_bar_to_a_reattempt():
    # Wiring test for the store-backed contributor ledger (PROTOCOL.md s6):
    # directly seeds a prior locked score rather than engineering exact AUC
    # outputs from XGBoost, which would make the test flaky for no benefit --
    # the threshold arithmetic itself is already covered by
    # tests/test_quality_gate.py.
    resp = client.post("/oracle/commit-model", json={"trees": [{"nodeid": 0, "leaf": 1.0}], "max_depth": 6})
    round_id = resp.json()["round_id"]
    rng = np.random.default_rng(11)

    val_X = rng.normal(size=(100, 2))
    val_y = (val_X[:, 0] + val_X[:, 1] > 0).astype(int)
    client.post(
        f"/oracle/rounds/{round_id}/commit-validation-set",
        json={"validation_X": val_X.tolist(), "validation_y": val_y.tolist()},
    )

    address = "0x90F79bf6EB2c4f870365E785982E1f101E93b906"  # Hardhat account #3
    # a prior below-bar attempt; the dataset rides along because carry-forward
    # needs the data, not just the score (PROTOCOL.md s6)
    prior = (np.zeros((4, 2)), np.array([0, 1, 0, 1]))
    store.lock_contributor_score(address, 7.0, prior, round_id)

    X = rng.normal(size=(80, 2))
    y = (X[:, 0] + X[:, 1] > 0).astype(int)
    resp = client.post(
        f"/oracle/rounds/{round_id}/screen",
        json={"new_dataset": {"X": X.tolist(), "y": y.tolist(), "address": address}, "threshold": 0.0},
    )
    body = resp.json()
    # 7.0 + 2.5 = 9.5 (stricter than the flat 8.0 bar) -- the re-admission bar
    # must reflect the contributor's own prior score, not just the flat floor.
    assert body["quality_bar"] == 9.5
    assert store.get_locked_score(address) == (body["quality_score"] if body["quality_approved"] else 7.0)


def test_run_shapley_rejects_a_malformed_contributor_address():
    resp = client.post("/oracle/commit-model", json={"trees": [{"nodeid": 0, "leaf": 1.0}], "max_depth": 6})
    round_id = resp.json()["round_id"]
    rng = np.random.default_rng(9)
    X, y = rng.normal(size=(10, 2)).tolist(), [0, 1] * 5

    resp = client.post(
        f"/oracle/rounds/{round_id}/run-shapley",
        json={
            "seed_hex": "0x" + "44" * 32,
            "contributors": [{"X": X, "y": y, "address": "0x000000000000000000000000000000000000bb"}],
            "validation_X": X,
            "validation_y": y,
            "k_rounds": 2,
        },
    )
    assert resp.status_code == 400


def test_reward_distribution_and_claim_proof_flow():
    rng = np.random.default_rng(4)
    n = 3
    addresses = [
        "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
        "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC",
        "0x90F79bf6EB2c4f870365E785982E1f101E93b906",
    ]
    contributors = []
    for i, addr in enumerate(addresses):
        X = rng.normal(size=(25, 2))
        y = (X[:, 0] + X[:, 1] + rng.normal(scale=i * 0.4, size=25) > 0).astype(int)
        contributors.append({"X": X.tolist(), "y": y.tolist(), "address": addr})
    val_X = rng.normal(size=(30, 2)).tolist()
    val_y = (np.array(val_X)[:, 0] + np.array(val_X)[:, 1] > 0).astype(int).tolist()

    resp = client.post("/oracle/commit-model", json={"trees": [{"nodeid": 0, "leaf": 1.0}], "max_depth": 6})
    round_id = resp.json()["round_id"]

    resp = client.post(
        f"/oracle/rounds/{round_id}/run-shapley",
        json={
            "seed_hex": "0x" + "22" * 32,
            "contributors": contributors,
            "validation_X": val_X,
            "validation_y": val_y,
            "k_rounds": 4,
        },
    )
    assert resp.status_code == 200

    # the frontend maps "my address" -> "my Shapley value" via this field
    status = client.get(f"/oracle/rounds/{round_id}").json()
    assert status["contributor_addresses"] == [Web3.to_checksum_address(a) for a in addresses]
    assert status["reward_distribution_posted"] is False

    # not finalized yet -> 404
    assert client.get(f"/oracle/rounds/{round_id}/claim-proof/{addresses[0]}").status_code == 404

    resp = client.post(
        f"/oracle/rounds/{round_id}/finalize-distribution", json={"total_reward_wei": "1000000000000000000000"}
    )
    assert resp.status_code == 200
    body = resp.json()
    reward_root = _h(body["reward_root"])
    assert set(body["amounts"].keys()) == set(addresses)
    assert client.get(f"/oracle/rounds/{round_id}").json()["reward_distribution_posted"] is True
    assert sum(int(v) for v in body["amounts"].values()) <= 1_000_000_000_000_000_000_000

    resp = client.get(f"/oracle/rounds/{round_id}/claim-proof/{addresses[0]}")
    assert resp.status_code == 200
    cp = resp.json()
    leaf = Web3.keccak(encode(["address", "uint256"], [Web3.to_checksum_address(addresses[0]), int(cp["amount"])]))
    assert _verify_proof(leaf, [_h(p) for p in cp["merkle_proof"]], reward_root)

    # well-formed but unregistered address -> 404; malformed address -> 400
    other = "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65"  # valid, just not one of `addresses`
    assert client.get(f"/oracle/rounds/{round_id}/claim-proof/{other}").status_code == 404
    assert client.get(f"/oracle/rounds/{round_id}/claim-proof/not-an-address").status_code == 400


def test_unknown_round_is_404():
    assert client.get("/oracle/rounds/999").status_code == 404
    assert client.get("/dispute/rounds/999/trace-proof/0").status_code == 404


def test_upload_dataset_fails_loud_without_an_ipfs_daemon():
    # No daemon is running in this environment -- confirms the endpoint fails
    # clearly (503) instead of silently accepting an unpinned dataset.
    resp = client.post("/contributors/upload-dataset", json={"X": [[1.0, 2.0]], "y": [1]})
    assert resp.status_code == 503


def test_screening_needs_an_address_and_is_rate_limited(monkeypatch):
    import main

    resp = client.post("/oracle/commit-model", json={"trees": [{"nodeid": 0, "leaf": 1.0}], "max_depth": 6})
    round_id = resp.json()["round_id"]
    rng = np.random.default_rng(3)
    val_X = rng.normal(size=(40, 2))
    val_y = (val_X[:, 0] + val_X[:, 1] > 0).astype(int)
    client.post(
        f"/oracle/rounds/{round_id}/commit-validation-set",
        json={"validation_X": val_X.tolist(), "validation_y": val_y.tolist()},
    )

    dataset = {"X": rng.normal(size=(40, 2)).tolist(), "y": [0, 1] * 20}

    # Screening trains models, so an unattributable one is free compute.
    resp = client.post(f"/oracle/rounds/{round_id}/screen", json={"new_dataset": dataset})
    assert resp.status_code == 400
    assert "address" in resp.json()["detail"]

    # An approval carries what the operator needs to admit them on-chain.
    monkeypatch.setattr(main, "SCREEN_MAX_PER_WINDOW", 2)
    main._screenings.clear()
    body = {"new_dataset": {**dataset, "address": CONTRIBUTOR}, "threshold": 0.0}
    first = client.post(f"/oracle/rounds/{round_id}/screen", json=body).json()
    if first["approved"]:
        assert first["admission"]["address"] == CONTRIBUTOR
        assert first["admission"]["score"] >= 0

    client.post(f"/oracle/rounds/{round_id}/screen", json=body)
    resp = client.post(f"/oracle/rounds/{round_id}/screen", json=body)
    assert resp.status_code == 429


def test_pending_admissions_only_returns_registered_current_round_contributors(monkeypatch):
    previous_round = client.post(
        "/oracle/commit-model", json={"trees": [{"nodeid": 0, "leaf": 1.0}], "max_depth": 6}
    ).json()["round_id"]
    round_id = client.post(
        "/oracle/commit-model", json={"trees": [{"nodeid": 0, "leaf": 1.0}], "max_depth": 6}
    ).json()["round_id"]

    prior = CONTRIBUTORS[0]
    unstaked = CONTRIBUTORS[1]
    pending = CONTRIBUTORS[2]
    already_admitted = CONTRIBUTORS[3]
    dataset = (np.array([[0.0, 1.0], [1.0, 0.0]]), np.array([0, 1]))
    trace_root = bytes.fromhex("11" * 32)

    store.lock_contributor_score(prior, 9.0, dataset, previous_round, 900_000, trace_root)
    store.lock_contributor_score(unstaked, 9.0, dataset, round_id, 900_000, trace_root)
    store.lock_contributor_score(pending, 9.0, dataset, round_id, 900_000, trace_root)
    store.lock_contributor_score(already_admitted, 9.0, dataset, round_id, 900_000, trace_root)

    registered = {pending, already_admitted}
    admitted = {already_admitted}
    monkeypatch.setattr(chain, "is_registered", lambda _round, address, _digest: address in registered)
    monkeypatch.setattr(chain, "is_admitted", lambda _round, address, _digest: address in admitted)

    response = client.get(f"/oracle/rounds/{round_id}/pending-admissions")

    assert response.status_code == 200
    assert [entry["address"] for entry in response.json()["pending"]] == [pending]
