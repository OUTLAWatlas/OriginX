"""Carry-forward round assembly (PROTOCOL.md s6).

The promise is that a contribution scoring at or above the auto-carry bar
enters later rounds with no action from its owner. That only means anything
if the server assembles the set itself: a caller-supplied contributor list
would make the quality gate in front of it decorative.
"""

import numpy as np
import pytest
from fastapi.testclient import TestClient

import chain
import store
from main import app
from shapley.quality_gate import AUTO_CARRY_BAR

client = TestClient(app)

A = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"
B = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"
C = "0x90F79bf6EB2c4f870365E785982E1f101E93b906"


@pytest.fixture(autouse=True)
def _reset_store():
    store.reset()
    yield


def _new_round():
    resp = client.post("/oracle/commit-model", json={"trees": [{"nodeid": 0, "leaf": 1.0}], "max_depth": 6})
    return resp.json()["round_id"]


def _dataset(seed, n=40):
    rng = np.random.default_rng(seed)
    X = rng.normal(size=(n, 2))
    y = (X[:, 0] + X[:, 1] > 0).astype(int)
    return (X, y)


def test_only_contributors_at_or_above_the_bar_are_assembled():
    round_one = _new_round()
    store.lock_contributor_score(A, 9.1, _dataset(1), round_one)
    store.lock_contributor_score(B, AUTO_CARRY_BAR, _dataset(2), round_one)  # exactly on the bar counts
    store.lock_contributor_score(C, 7.9, _dataset(3), round_one)  # just under does not

    body = client.get(f"/oracle/rounds/{round_one}/contributor-set").json()
    # Same round, so they tiebreak by address: B (0x3C44) sorts before A (0x7099).
    assert [c["address"] for c in body["contributors"]] == [B, A]
    assert body["auto_carry_bar"] == AUTO_CARRY_BAR


def test_a_later_round_inherits_standing_without_resubmission():
    round_one = _new_round()
    store.lock_contributor_score(A, 9.1, _dataset(1), round_one)

    round_two = _new_round()
    store.lock_contributor_score(B, 8.5, _dataset(2), round_two)

    body = client.get(f"/oracle/rounds/{round_two}/contributor-set").json()
    by_addr = {c["address"]: c for c in body["contributors"]}

    # A never touched round two, and is in it anyway -- that is carry-forward.
    assert by_addr[A]["carried_forward"] is True
    assert by_addr[A]["earned_in_round"] == round_one
    # B was screened into this round directly, so it is not "carried".
    assert by_addr[B]["carried_forward"] is False


def test_assembly_is_stable_rather_than_insertion_ordered():
    round_one = _new_round()
    for addr in (C, A, B):
        store.lock_contributor_score(addr, 9.0, _dataset(hash(addr) % 50), round_one)

    first = [c["address"] for c in client.get(f"/oracle/rounds/{round_one}/contributor-set").json()["contributors"]]
    second = [c["address"] for c in client.get(f"/oracle/rounds/{round_one}/contributor-set").json()["contributors"]]
    assert first == second == sorted([A, B, C])


SEED = "0x" + "cd" * 32


def _round_ready_to_value(monkeypatch, registered):
    """A round with a validation set and two qualifying contributors, of whom
    only `registered` have staked on-chain."""
    monkeypatch.setattr(chain, "round_seed", lambda round_id: SEED)
    monkeypatch.setattr(chain, "is_admitted", lambda round_id, address, digest: address in registered)
    # The chain's admission order is the contributor order the round is valued in.
    monkeypatch.setattr(chain, "round_contributors", lambda round_id: sorted(registered))
    round_id = _new_round()
    val_X = np.random.default_rng(9).normal(size=(40, 2))
    val_y = (val_X[:, 0] + val_X[:, 1] > 0).astype(int)
    client.post(
        f"/oracle/rounds/{round_id}/commit-validation-set",
        json={"validation_X": val_X.tolist(), "validation_y": val_y.tolist()},
    )
    store.lock_contributor_score(A, 9.2, _dataset(1), round_id)
    store.lock_contributor_score(B, 8.4, _dataset(2), round_id)
    return round_id


def _value(round_id, **extra):
    return client.post(
        f"/oracle/rounds/{round_id}/run-shapley",
        json={
            "use_registered_set": True,
            "k_rounds": 3,
            "model_params": {"n_estimators": 4, "max_depth": 2, "learning_rate": 0.4},
            **extra,
        },
    )


def test_run_shapley_can_value_the_assembled_set_instead_of_a_supplied_one(monkeypatch):
    round_id = _round_ready_to_value(monkeypatch, registered={A, B})
    resp = _value(round_id)
    assert resp.status_code == 200, resp.text
    assert len(resp.json()["shapley_values"]) == 2
    # Addresses come from the ledger, so the round can go straight to locking.
    assert store.get_round(round_id).contributor_addresses == [B, A]


def test_a_contributor_who_never_staked_is_not_valued(monkeypatch):
    round_id = _round_ready_to_value(monkeypatch, registered={A})
    assert _value(round_id).status_code == 200
    assert store.get_round(round_id).contributor_addresses == [A]


def test_the_operator_cannot_choose_the_seed(monkeypatch):
    round_id = _round_ready_to_value(monkeypatch, registered={A, B})
    resp = _value(round_id, seed_hex="0x" + "ab" * 32)
    assert resp.status_code == 409
    assert "does not match" in resp.json()["detail"]


def test_valuation_waits_for_the_seed_to_be_revealed(monkeypatch):
    round_id = _round_ready_to_value(monkeypatch, registered={A, B})
    monkeypatch.setattr(chain, "round_seed", lambda round_id: None)
    assert _value(round_id).status_code == 409


def test_registered_set_run_refuses_when_nobody_clears_the_bar():
    round_id = _new_round()
    store.lock_contributor_score(A, 6.0, _dataset(1), round_id)

    resp = client.post(
        f"/oracle/rounds/{round_id}/run-shapley",
        json={"seed_hex": "0x" + "cd" * 32, "use_registered_set": True, "k_rounds": 2},
    )
    assert resp.status_code == 409
    assert "auto-carry bar" in resp.json()["detail"]


def test_supplying_neither_contributors_nor_the_flag_is_rejected():
    round_id = _new_round()
    resp = client.post(f"/oracle/rounds/{round_id}/run-shapley", json={"seed_hex": "0x" + "cd" * 32})
    assert resp.status_code == 422
