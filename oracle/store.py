"""Round storage for the oracle server, held in memory and mirrored to disk.

ponytail: a pickle file, not Postgres. A round holds numpy arrays, raw digests
and a fitted XGBClassifier, so JSON would mean writing a codec for each; pickle
takes them as they are. One oracle process at demo scale does not need more.
The file is only ever written and read by this process on the local disk, which
is the one setting where pickle's deserialisation risk does not apply -- do not
point ORACLE_STATE at anything another party can write.

Without this the oracle lost every round on restart, which in practice meant
losing them constantly: the committed seed, the evaluation trace a dispute is
opened against, and the contributor ledger carry-forward depends on all
vanished together.

Swap for Postgres when more than one process needs to serve rounds, and the
sequential run-shapley loop for a task queue when K makes wall-clock time
matter.
"""

from __future__ import annotations

import os
import pickle
import tempfile
from threading import Lock
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional

# Empty disables persistence, which is what the test suite runs with.
STATE_PATH = os.environ.get("ORACLE_STATE", str(Path(__file__).resolve().parent / ".state" / "rounds.pkl"))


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
    validation: Optional[Any] = None  # shapley.verifiable.ValidationSet
    marginal_totals: Optional[List[int]] = None  # per contributor, x1e6
    step_records: Optional[List[Any]] = None  # CoalitionRecord per trace step
    fitted_model: Optional[Any] = None  # the full XGBClassifier, for SHAP reports
    validation_X: Optional[Any] = None
    contributor_addresses: Optional[List[str]] = None
    reward_root: Optional[bytes] = None
    reward_amounts: Optional[Dict[str, int]] = None
    reward_leaves: Optional[List[bytes]] = None
    validation_y: Optional[Any] = None  # paired with validation_X, sealed via commit-validation-set
    accepted_datasets: List[Any] = field(default_factory=list)  # (X, y) tuples, grows as LOO approves
    share_bps: Optional[Dict[str, int]] = None  # locked split posted to ModelMarketplace
    from_chain: bool = False  # valued with the on-chain seed and registered contributors only


_rounds: Dict[int, Round] = {}
_next_id = 1
_round_lock = Lock()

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
    # What the on-chain quality gate needs to admit them: the standalone AUC
    # x1e6 and the one-step trace the score came from.
    admission_score: Optional[int] = None
    admission_trace_root: Optional[bytes] = None


# Cross-round contributor quality ledger (PROTOCOL.md s6): the whole point of
# carry-forward is that a good contributor's standing survives past the round
# they earned it in, so this deliberately lives outside the per-round Round
# dataclass above.
_contributor_ledger: Dict[str, ContributorRecord] = {}


def create_round(
    tree_dumps: List[dict],
    tree_hashes: List[bytes],
    model_root: bytes,
    max_depth: int,
    round_id: Optional[int] = None,
) -> Round:
    global _next_id
    with _round_lock:
        assigned_id = _next_id if round_id is None else round_id
        if assigned_id in _rounds:
            raise ValueError(f"round {assigned_id} already exists")
        r = Round(
            round_id=assigned_id,
            tree_dumps=tree_dumps,
            tree_hashes=tree_hashes,
            model_root=model_root,
            max_depth=max_depth,
        )
        _rounds[assigned_id] = r
        _next_id = max(_next_id, assigned_id + 1)
        return r


def get_round(round_id: int) -> Round:
    return _rounds[round_id]


def has_round(round_id: int) -> bool:
    return round_id in _rounds


def next_round_id() -> int:
    return _next_id


def lock_contributor_score(
    address: str,
    quality_score: float,
    dataset: Any,
    round_id: int,
    admission_score: Optional[int] = None,
    admission_trace_root: Optional[bytes] = None,
) -> None:
    _contributor_ledger[address] = ContributorRecord(
        address=address,
        quality_score=quality_score,
        dataset=dataset,
        earned_in_round=round_id,
        admission_score=admission_score,
        admission_trace_root=admission_trace_root,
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


def save() -> None:
    """Mirror state to disk. Written to a temporary file and moved into place,
    so an interrupted write cannot leave a half-serialised file behind that
    fails to load on the next start."""
    if not STATE_PATH:
        return
    path = Path(STATE_PATH)
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = {"rounds": _rounds, "next_id": _next_id, "ledger": _contributor_ledger}

    fd, tmp = tempfile.mkstemp(dir=str(path.parent), suffix=".tmp")
    try:
        with os.fdopen(fd, "wb") as fh:
            pickle.dump(payload, fh)
        os.replace(tmp, path)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise


def load() -> bool:
    """Restore state written by a previous run. Returns whether anything loaded."""
    global _next_id
    if not STATE_PATH or not Path(STATE_PATH).exists():
        return False
    try:
        with open(STATE_PATH, "rb") as fh:
            payload = pickle.load(fh)
    except Exception:
        # A state file this process cannot read is not worth crashing over:
        # starting empty loses rounds, refusing to start loses the service.
        return False

    _rounds.clear()
    _rounds.update(payload.get("rounds", {}))
    _contributor_ledger.clear()
    _contributor_ledger.update(payload.get("ledger", {}))
    _next_id = payload.get("next_id", 1)
    return True
