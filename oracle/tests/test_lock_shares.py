"""The share-locking gate (PROTOCOL.md s4).

Locking is permanent on-chain, so the gate in front of it is the part worth
testing: a round whose computation was contradicted by a won provider dispute
must not lock, and the oracle must decide that from the chain rather than from
anything the caller said.
"""

import numpy as np
import pytest
from fastapi.testclient import TestClient

import chain
import store
from main import app

client = TestClient(app)


@pytest.fixture(autouse=True)
def _reset_store():
    store.reset()
    yield


def _round_with_shapley(monkeypatch, addresses, values, k_rounds=200):
    """`values` are Shapley values; the round stores the integer marginal totals
    they average, which is what the split is apportioned from."""
    resp = client.post("/oracle/commit-model", json={"trees": [{"nodeid": 0, "leaf": 1.0}], "max_depth": 6})
    round_id = resp.json()["round_id"]
    r = store.get_round(round_id)
    r.shapley_values = values
    r.marginal_totals = [round(v * k_rounds * 1_000_000) for v in values]
    r.from_chain = True
    r.contributor_addresses = addresses
    r.eval_trace_root = b"r" * 32
    # K=200 per contributor: comfortably inside the default precision tolerance,
    # so these tests exercise the dispute gate rather than the K gate.
    r.tuple_hashes = [b"h" * 32] * (k_rounds * len(addresses))
    return round_id


A = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"
B = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"


def test_locks_shares_when_no_dispute_was_lost(monkeypatch):
    monkeypatch.setattr(chain, "won_disputes_against", lambda root, kind=None: [])
    round_id = _round_with_shapley(monkeypatch, [A, B], [0.03, 0.01])

    resp = client.post(f"/oracle/rounds/{round_id}/lock-shares")
    assert resp.status_code == 200
    body = resp.json()
    assert body["total_bps"] == 10_000
    assert body["contributors"] == [A, B]
    assert body["share_bps"] == [7500, 2500]
    assert body["chain_checked"] is True


def test_refuses_to_lock_a_round_that_lost_a_provider_dispute(monkeypatch):
    monkeypatch.setattr(chain, "won_disputes_against", lambda root, kind=None: [7])
    round_id = _round_with_shapley(monkeypatch, [A, B], [0.03, 0.01])

    resp = client.post(f"/oracle/rounds/{round_id}/lock-shares")
    assert resp.status_code == 409
    # The round is refused, not patched with a guessed correction.
    assert "contradicted on-chain" in resp.json()["detail"]
    assert store.get_round(round_id).share_bps is None


def test_refuses_to_lock_a_round_valued_from_caller_supplied_inputs(monkeypatch):
    monkeypatch.setattr(chain, "won_disputes_against", lambda root, kind=None: [])
    round_id = _round_with_shapley(monkeypatch, [A, B], [0.03, 0.01])
    store.get_round(round_id).from_chain = False

    resp = client.post(f"/oracle/rounds/{round_id}/lock-shares")
    assert resp.status_code == 409
    assert "on-chain seed" in resp.json()["detail"]


def test_unreachable_chain_blocks_locking_by_default(monkeypatch):
    def boom(root, kind=None):
        raise chain.ChainUnavailable("no chain reachable at http://127.0.0.1:8545")

    monkeypatch.setattr(chain, "won_disputes_against", boom)
    round_id = _round_with_shapley(monkeypatch, [A, B], [0.03, 0.01])

    resp = client.post(f"/oracle/rounds/{round_id}/lock-shares")
    assert resp.status_code == 503


def test_unreachable_chain_can_be_overridden_explicitly(monkeypatch):
    def boom(root, kind=None):
        raise chain.ChainUnavailable("no chain reachable")

    monkeypatch.setattr(chain, "won_disputes_against", boom)
    round_id = _round_with_shapley(monkeypatch, [A, B], [0.03, 0.01])

    resp = client.post(f"/oracle/rounds/{round_id}/lock-shares?require_chain=false")
    assert resp.status_code == 200
    # Flagged honestly so the caller knows the gate did not actually run.
    assert resp.json()["chain_checked"] is False


def test_round_without_shapley_values_cannot_lock(monkeypatch):
    monkeypatch.setattr(chain, "won_disputes_against", lambda root, kind=None: [])
    resp = client.post("/oracle/commit-model", json={"trees": [{"nodeid": 0, "leaf": 1.0}], "max_depth": 6})
    round_id = resp.json()["round_id"]

    assert client.post(f"/oracle/rounds/{round_id}/lock-shares").status_code == 404


def test_round_where_nobody_contributed_positive_value_is_refused(monkeypatch):
    monkeypatch.setattr(chain, "won_disputes_against", lambda root, kind=None: [])
    round_id = _round_with_shapley(monkeypatch, [A, B], [-0.01, 0.0])

    resp = client.post(f"/oracle/rounds/{round_id}/lock-shares")
    assert resp.status_code == 409


def test_refuses_to_lock_a_split_computed_at_too_small_a_k(monkeypatch):
    monkeypatch.setattr(chain, "won_disputes_against", lambda root, kind=None: [])
    round_id = _round_with_shapley(monkeypatch, [A, B], [0.03, 0.01])
    # K=4: the evaluation puts the expected share gap well over 2000 bps there.
    store.get_round(round_id).tuple_hashes = [b"h" * 32] * (4 * 2)

    resp = client.post(f"/oracle/rounds/{round_id}/lock-shares")
    assert resp.status_code == 409
    assert "tolerance" in resp.json()["detail"]
    assert store.get_round(round_id).share_bps is None


def test_an_imprecise_split_can_be_locked_deliberately(monkeypatch):
    monkeypatch.setattr(chain, "won_disputes_against", lambda root, kind=None: [])
    round_id = _round_with_shapley(monkeypatch, [A, B], [0.03, 0.01])
    store.get_round(round_id).tuple_hashes = [b"h" * 32] * (4 * 2)

    resp = client.post(f"/oracle/rounds/{round_id}/lock-shares?tolerance_bps=5000")
    assert resp.status_code == 200
    # Reported honestly rather than hidden, so the caller owns the choice.
    assert resp.json()["k_rounds"] == 4
    assert resp.json()["estimated_bps_gap"] > 2000


def test_lock_reports_the_precision_it_locked_at(monkeypatch):
    monkeypatch.setattr(chain, "won_disputes_against", lambda root, kind=None: [])
    round_id = _round_with_shapley(monkeypatch, [A, B], [0.03, 0.01])

    body = client.post(f"/oracle/rounds/{round_id}/lock-shares").json()
    assert body["k_rounds"] == 200
    assert 300 < body["estimated_bps_gap"] < 400  # 4780/sqrt(200)
