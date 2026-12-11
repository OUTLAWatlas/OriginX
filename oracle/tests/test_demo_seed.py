import numpy as np
from eth_account import Account
from eth_account.messages import encode_defunct
from fastapi.testclient import TestClient

import auth
import chain
import store
from main import app

client = TestClient(app)
OPERATOR_KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"
OPERATOR = Account.from_key(OPERATOR_KEY).address


def _signature(round_id: int) -> str:
    message = auth.operator_message("seed-demo-round", round_id)
    return Account.sign_message(encode_defunct(text=message), private_key=OPERATOR_KEY).signature.hex()


def setup_function():
    store.reset()


def test_seed_demo_round_requires_the_deployed_operator(monkeypatch):
    monkeypatch.setattr(auth, "AUTH_ENABLED", True)
    monkeypatch.setattr(auth, "operator_address", lambda: OPERATOR)
    monkeypatch.setattr(chain, "round_exists", lambda round_id: False)

    response = client.post("/oracle/demo/seed-round", json={"round_id": 1})

    assert response.status_code == 401
    assert response.json()["detail"] == "operator signature required for seed-demo-round"
    assert not store.has_round(1)


def test_seed_demo_round_refuses_disabled_authentication(monkeypatch):
    monkeypatch.setattr(auth, "AUTH_ENABLED", False)

    response = client.post("/oracle/demo/seed-round", json={"round_id": 1})

    assert response.status_code == 503
    assert response.json()["detail"] == "Synthetic round setup requires ORACLE_AUTH=1"
    assert not store.has_round(1)


def test_operator_can_seed_one_synthetic_round_and_cannot_replay_it(monkeypatch):
    monkeypatch.setattr(auth, "AUTH_ENABLED", True)
    monkeypatch.setattr(auth, "operator_address", lambda: OPERATOR)
    monkeypatch.setattr(chain, "round_exists", lambda round_id: False)
    body = {"round_id": 1, "operator_signature": _signature(1)}

    response = client.post("/oracle/demo/seed-round", json=body)

    assert response.status_code == 200
    result = response.json()
    assert result["round_id"] == 1
    assert result["n_trees"] > 0
    assert result["validation_points"] == 96
    status = client.get("/oracle/rounds/1")
    assert status.status_code == 200
    assert status.json()["validation_hash"] == result["validation_hash"]

    replay = client.post("/oracle/demo/seed-round", json=body)
    assert replay.status_code == 409
    assert store.next_round_id() == 2


def test_demo_round_can_skip_an_id_already_used_on_chain(monkeypatch):
    monkeypatch.setattr(auth, "AUTH_ENABLED", True)
    monkeypatch.setattr(auth, "operator_address", lambda: OPERATOR)
    monkeypatch.setattr(chain, "round_exists", lambda round_id: round_id == 1)

    response = client.post(
        "/oracle/demo/seed-round",
        json={"round_id": 2, "operator_signature": _signature(2)},
    )

    assert response.status_code == 200
    assert response.json()["round_id"] == 2
    assert store.next_round_id() == 3


def test_seed_demo_round_refuses_existing_chain_round(monkeypatch):
    monkeypatch.setattr(auth, "AUTH_ENABLED", True)
    monkeypatch.setattr(auth, "operator_address", lambda: OPERATOR)
    monkeypatch.setattr(chain, "round_exists", lambda round_id: True)

    response = client.post(
        "/oracle/demo/seed-round",
        json={"round_id": 1, "operator_signature": _signature(1)},
    )

    assert response.status_code == 409
    assert "already exists" in response.json()["detail"]
    assert not store.has_round(1)


def test_synthetic_sample_clears_the_round_screening_gate(monkeypatch):
    monkeypatch.setattr(auth, "AUTH_ENABLED", True)
    monkeypatch.setattr(auth, "operator_address", lambda: OPERATOR)
    monkeypatch.setattr(chain, "round_exists", lambda round_id: False)
    seeded = client.post(
        "/oracle/demo/seed-round",
        json={"round_id": 1, "operator_signature": _signature(1)},
    )
    assert seeded.status_code == 200

    sample = []
    for i in range(96):
        feature_a = round(((i * 37) % 97) / 24 - 2, 3)
        feature_b = round(((i * 53) % 89) / 22 - 2, 3)
        sample.append([feature_a, feature_b, int(feature_a + feature_b > 0)])
    data = np.asarray(sample)
    monkeypatch.setattr(auth, "AUTH_ENABLED", False)

    response = client.post(
        "/oracle/rounds/1/screen",
        json={
            "new_dataset": {
                "address": OPERATOR,
                "X": data[:, :2].tolist(),
                "y": data[:, 2].astype(int).tolist(),
            },
            "threshold": 0.005,
        },
    )

    assert response.status_code == 200
    assert response.json()["approved"] is True
    assert response.json()["quality_score"] >= 8.0
