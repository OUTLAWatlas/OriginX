"""In-memory round storage for the oracle server.

ponytail: no Postgres/Redis yet -- a single dict is plenty for one oracle
process serving a class demo (see oracle/demo for the scale this runs at).
Swap for real persistence when the oracle needs to survive restarts or run
as more than one process; swap the sequential run-shapley loop for a Redis
task queue when K is large enough that wall-clock time actually matters.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional


@dataclass
class Round:
    round_id: int
    tree_dumps: List[dict]
    tree_hashes: List[bytes]
    model_root: bytes
    max_depth: int
    shapley_values: Optional[List[float]] = None
    tuple_hashes: Optional[List[bytes]] = None
    tuples: Optional[List[dict]] = None
    eval_trace_root: Optional[bytes] = None
    partial_sum_root: Optional[bytes] = None
    tree_outputs_fixed: Optional[List[int]] = None
    input_x: Optional[bytes] = None
    fitted_model: Optional[Any] = None  # the full XGBClassifier, for SHAP reports
    validation_X: Optional[Any] = None
    contributor_addresses: Optional[List[str]] = None
    reward_root: Optional[bytes] = None
    reward_amounts: Optional[Dict[str, int]] = None
    reward_leaves: Optional[List[bytes]] = None
    validation_y: Optional[Any] = None  # paired with validation_X, sealed via commit-validation-set
    accepted_datasets: List[Any] = field(default_factory=list)  # (X, y) tuples, grows as LOO approves
    share_bps: Optional[Dict[str, int]] = None  # locked split posted to ModelMarketplace


_rounds: Dict[int, Round] = {}
_next_id = 1

@dataclass
class ContributorRecord:
    """One contributor's standing, carried across rounds (PROTOCOL.md s6).

    Holds the dataset itself, not just the score: auto-carry-forward means a
    high-scoring contribution enters later rounds with no action from its
    owner, and that is only possible if the data is still here to enter with.
    """

    address: str
    quality_score: float
    dataset: Any  # (X, y) arrays, exactly as screened
    earned_in_round: int


# Cross-round contributor quality ledger (PROTOCOL.md s6): the whole point of
# carry-forward is that a good contributor's standing survives past the round
# they earned it in, so this deliberately lives outside the per-round Round
# dataclass above.
_contributor_ledger: Dict[str, ContributorRecord] = {}


def create_round(tree_dumps: List[dict], tree_hashes: List[bytes], model_root: bytes, max_depth: int) -> Round:
    global _next_id
    r = Round(round_id=_next_id, tree_dumps=tree_dumps, tree_hashes=tree_hashes, model_root=model_root, max_depth=max_depth)
    _rounds[_next_id] = r
    _next_id += 1
    return r


def get_round(round_id: int) -> Round:
    return _rounds[round_id]


def lock_contributor_score(address: str, quality_score: float, dataset: Any, round_id: int) -> None:
    _contributor_ledger[address] = ContributorRecord(
        address=address, quality_score=quality_score, dataset=dataset, earned_in_round=round_id
    )


def get_locked_score(address: str) -> Optional[float]:
    rec = _contributor_ledger.get(address)
    return rec.quality_score if rec else None


def get_contributor_record(address: str) -> Optional[ContributorRecord]:
    return _contributor_ledger.get(address)


def contributors_at_or_above(bar: float) -> List[ContributorRecord]:
    """Everyone whose locked score clears the bar, oldest standing first.

    Ordering is by the round they earned their standing in, so an assembled
    contributor set is stable across calls rather than dict-insertion luck.
    """
    return sorted(
        (rec for rec in _contributor_ledger.values() if rec.quality_score >= bar),
        key=lambda rec: (rec.earned_in_round, rec.address),
    )


def reset() -> None:
    """Test-only: clear all rounds (and the contributor ledger) between test cases."""
    global _next_id
    _rounds.clear()
    _contributor_ledger.clear()
    _next_id = 1
