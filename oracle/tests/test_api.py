"""M5 check: drive the oracle API exactly like a DisputeInterface would --
commit a model, run Shapley over HTTP, then fetch each proof type and
verify it independently with the same merkle_utils M3 already tests.
"""

import json

import numpy as np
import pytest
from fastapi.testclient import TestClient
from web3 import Web3
from xgboost import XGBClassifier

import store
from main import app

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
    model_root = _h(resp.json()["model_root"])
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

    # 3. trace-proof verifies against the committed eval trace root
    resp = client.get(f"/dispute/rounds/{round_id}/trace-proof/0")
    assert resp.status_code == 200
    tp = resp.json()
    from eth_abi import encode

    leaf = Web3.keccak(encode(["uint256", "bytes32"], [0, _h(tp["tuple_hash"])]))
    assert _verify_proof(leaf, [_h(p) for p in tp["merkle_proof"]], eval_root)

    # unknown step -> 404
    assert client.get(f"/dispute/rounds/{round_id}/trace-proof/{n_steps + 5}").status_code == 404

    # 4. commit partial sums for a disputed validation point
    resp = client.post(f"/dispute/rounds/{round_id}/commit-partial-sums", json={"validation_point": val_X[0]})
    assert resp.status_code == 200
    ps = resp.json()
    ps_root = _h(ps["partial_sum_root"])
    assert len(ps["tree_outputs"]) == len(tree_dumps)

    # 5. partial-sum-proof verifies
    resp = client.get(f"/dispute/rounds/{round_id}/partial-sum-proof/0")
    assert resp.status_code == 200
    psp = resp.json()
    ps_leaf = Web3.keccak(encode(["uint256", "int256"], [0, psp["partial_sum"]]))
    assert _verify_proof(ps_leaf, [_h(p) for p in psp["merkle_proof"]], ps_root)

    # 6. tree-params verifies against the model root
    resp = client.get(f"/dispute/rounds/{round_id}/tree-params/0")
    assert resp.status_code == 200
    tpar = resp.json()
    tree_hash = Web3.keccak(_h(tpar["tree_params_hex"]))
    assert tree_hash.hex() == tpar["tree_hash"][2:]
    model_leaf = Web3.keccak(encode(["uint256", "bytes32"], [0, tree_hash]))
    assert _verify_proof(model_leaf, [_h(p) for p in tpar["model_merkle_proof"]], model_root)


def test_unknown_round_is_404():
    assert client.get("/oracle/rounds/999").status_code == 404
    assert client.get("/dispute/rounds/999/trace-proof/0").status_code == 404
