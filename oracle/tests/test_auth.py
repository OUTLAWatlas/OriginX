"""Oracle authentication.

Before this existed, /screen took whatever address the caller typed. An
approved screening overwrites that address's ledger record, so anyone could
submit junk as you and replace the contribution you were carrying forward.
That attack is what these tests are about.
"""

import numpy as np
import pytest
from eth_account import Account
from eth_account.messages import encode_defunct
from fastapi.testclient import TestClient

import auth
import store
from main import app

client = TestClient(app)

# Hardhat accounts #1 and #2. Public by design, local only.
ALICE_KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"
MALLORY_KEY = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a"
ALICE = Account.from_key(ALICE_KEY).address
MALLORY = Account.from_key(MALLORY_KEY).address


@pytest.fixture(autouse=True)
def _enforce_auth(monkeypatch):
    # The rest of the suite runs with auth off; these tests need it on.
    monkeypatch.setattr(auth, "AUTH_ENABLED", True)
    store.reset()
    yield


def _sign(key: str, message: str) -> str:
    return Account.sign_message(encode_defunct(text=message), private_key=key).signature.hex()


def _dataset(seed=0, n=50):
    rng = np.random.default_rng(seed)
    X = rng.normal(size=(n, 2))
    y = (X[:, 0] + X[:, 1] > 0).astype(int)
    return X, y


def _round_ready(monkeypatch):
    monkeypatch.setattr(auth, "AUTH_ENABLED", False)  # set the round up unauthenticated
    rid = client.post("/oracle/commit-model", json={"trees": [{"nodeid": 0, "leaf": 1.0}], "max_depth": 6}).json()[
        "round_id"
    ]
    vX, vy = _dataset(99, 60)
    client.post(
        f"/oracle/rounds/{rid}/commit-validation-set",
        json={"validation_X": vX.tolist(), "validation_y": vy.tolist()},
    )
    monkeypatch.setattr(auth, "AUTH_ENABLED", True)
    return rid


def _screen_body(X, y, address, signature=None):
    body = {"new_dataset": {"X": X.tolist(), "y": y.tolist(), "address": address}, "threshold": 0.0}
    if signature:
        body["signature"] = signature
    return body


def test_screening_for_an_address_requires_a_signature(monkeypatch):
    rid = _round_ready(monkeypatch)
    X, y = _dataset(1)
    resp = client.post(f"/oracle/rounds/{rid}/screen", json=_screen_body(X, y, ALICE))
    assert resp.status_code == 401


def test_mallory_cannot_submit_data_as_alice(monkeypatch):
    rid = _round_ready(monkeypatch)
    X, y = _dataset(2)

    from ipfs.dataset import canonical_dataset_bytes, dataset_hash

    digest = "0x" + dataset_hash(canonical_dataset_bytes(X.tolist(), y.tolist())).hex()
    # Mallory signs honestly, but with her own key, while claiming Alice's address.
    mallory_sig = _sign(MALLORY_KEY, auth.contributor_message(rid, digest))

    resp = client.post(f"/oracle/rounds/{rid}/screen", json=_screen_body(X, y, ALICE, mallory_sig))
    assert resp.status_code == 401
    assert MALLORY.lower() in resp.json()["detail"].lower()
    # Alice's standing is untouched.
    assert store.get_locked_score(ALICE) is None


def test_alice_can_submit_her_own_data(monkeypatch):
    rid = _round_ready(monkeypatch)
    X, y = _dataset(3, 80)

    from ipfs.dataset import canonical_dataset_bytes, dataset_hash

    digest = "0x" + dataset_hash(canonical_dataset_bytes(X.tolist(), y.tolist())).hex()
    sig = _sign(ALICE_KEY, auth.contributor_message(rid, digest))

    resp = client.post(f"/oracle/rounds/{rid}/screen", json=_screen_body(X, y, ALICE, sig))
    assert resp.status_code == 200


def test_a_signature_for_one_round_does_not_work_for_another(monkeypatch):
    rid = _round_ready(monkeypatch)
    X, y = _dataset(4, 80)

    from ipfs.dataset import canonical_dataset_bytes, dataset_hash

    digest = "0x" + dataset_hash(canonical_dataset_bytes(X.tolist(), y.tolist())).hex()
    # Signed for a different round: the message binds to the round id.
    wrong_round_sig = _sign(ALICE_KEY, auth.contributor_message(rid + 1, digest))

    resp = client.post(f"/oracle/rounds/{rid}/screen", json=_screen_body(X, y, ALICE, wrong_round_sig))
    assert resp.status_code == 401


def test_a_signature_for_one_dataset_does_not_work_for_another(monkeypatch):
    rid = _round_ready(monkeypatch)
    X, y = _dataset(5, 80)
    other_X, other_y = _dataset(6, 80)

    from ipfs.dataset import canonical_dataset_bytes, dataset_hash

    other_digest = "0x" + dataset_hash(canonical_dataset_bytes(other_X.tolist(), other_y.tolist())).hex()
    sig = _sign(ALICE_KEY, auth.contributor_message(rid, other_digest))

    # Signature is Alice's and for this round, but authorises different data.
    resp = client.post(f"/oracle/rounds/{rid}/screen", json=_screen_body(X, y, ALICE, sig))
    assert resp.status_code == 401


def test_operator_actions_reject_a_non_operator(monkeypatch):
    monkeypatch.setattr(auth, "operator_address", lambda: ALICE)
    sig = _sign(MALLORY_KEY, auth.operator_message("commit-model", 0))

    resp = client.post(
        "/oracle/commit-model",
        json={"trees": [{"nodeid": 0, "leaf": 1.0}], "max_depth": 6, "operator_signature": sig},
    )
    assert resp.status_code == 403


def test_operator_actions_accept_the_operator(monkeypatch):
    monkeypatch.setattr(auth, "operator_address", lambda: ALICE)
    sig = _sign(ALICE_KEY, auth.operator_message("commit-model", 0))

    resp = client.post(
        "/oracle/commit-model",
        json={"trees": [{"nodeid": 0, "leaf": 1.0}], "max_depth": 6, "operator_signature": sig},
    )
    assert resp.status_code == 200


def test_an_unsigned_operator_action_is_refused(monkeypatch):
    monkeypatch.setattr(auth, "operator_address", lambda: ALICE)
    resp = client.post("/oracle/commit-model", json={"trees": [{"nodeid": 0, "leaf": 1.0}], "max_depth": 6})
    assert resp.status_code == 401


def test_a_malformed_signature_is_rejected_not_crashed(monkeypatch):
    rid = _round_ready(monkeypatch)
    X, y = _dataset(7)
    resp = client.post(f"/oracle/rounds/{rid}/screen", json=_screen_body(X, y, ALICE, "0xnonsense"))
    assert resp.status_code == 401
