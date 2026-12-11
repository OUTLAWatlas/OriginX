"""Committed-seed Truncated Monte Carlo Shapley.

The one novel piece here (Contribution 1): permutations are derived from a
public seed committed on-chain instead of unseeded randomness, so any two nodes
running this with the same seed get byte-identical output. Everything else is
standard TMC-Shapley (Ghorbani & Zou, 2019).
"""

from __future__ import annotations

from typing import Callable, List, Optional, Sequence, Tuple

from eth_abi import encode
from web3 import Web3

Utility = Callable[[List[int]], float]


def get_permutation(seed_hex: str, round_idx: int, n: int) -> List[int]:
    """Deterministic permutation for one Monte Carlo round.

    Fisher-Yates, drawing each swap from keccak256(seed, round, i). Must match
    contracts/contracts/Permutation.sol: DisputeGame recomputes a step's
    contributor from the seed, so a permutation the chain cannot derive is a
    permutation the oracle could have invented.

    An earlier version seeded Python's Mersenne Twister with the seed modulo
    2**32, which no contract can reproduce and which threw away 224 bits --
    few enough that every possible permutation set could be ground out offline.
    """
    seed = Web3.to_bytes(hexstr=seed_hex).rjust(32, b"\x00")
    perm = list(range(n))
    for i in range(n, 1, -1):
        draw = int.from_bytes(Web3.keccak(encode(["bytes32", "uint256", "uint256"], [seed, round_idx, i - 1])), "big")
        j = draw % i
        perm[i - 1], perm[j] = perm[j], perm[i - 1]
    return perm


def tmc_shapley(
    seed_hex: str,
    n: int,
    utility: Utility,
    k_rounds: int,
    empty_value: float = 0.0,
    truncation_tol: Optional[float] = None,
) -> List[float]:
    """Estimate Shapley values for `n` contributors via committed-seed TMC.

    utility(indices) -> V(S): performance of the model trained on that subset.
    Returns one estimate per contributor index, in order 0..n-1.
    """
    v_full = utility(list(range(n))) if truncation_tol is not None else None

    totals = [0.0] * n
    counts = [0] * n

    for k in range(k_rounds):
        perm = get_permutation(seed_hex, k, n)
        running: List[int] = []
        v_prev = empty_value

        for pos, idx in enumerate(perm):
            running.append(idx)
            v_curr = utility(running)
            totals[idx] += v_curr - v_prev
            counts[idx] += 1
            v_prev = v_curr

            if truncation_tol is not None and abs(v_curr - v_full) < truncation_tol:
                for remaining in perm[pos + 1 :]:
                    counts[remaining] += 1  # marginal contribution treated as 0
                break

    return [totals[i] / counts[i] if counts[i] else 0.0 for i in range(n)]


def make_xgboost_utility(
    datasets: Sequence[Tuple],
    validation_X,
    validation_y,
    model_params: dict,
) -> Utility:
    """V(S) = held-out AUC of an XGBoost model trained on the union of the
    given contributor indices' (X, y) data. V(empty set) = 0.5 (random baseline).
    """
    import numpy as np
    from sklearn.metrics import roc_auc_score
    from xgboost import XGBClassifier

    def v(indices: List[int]) -> float:
        if not indices:
            return 0.5
        X = np.vstack([datasets[i][0] for i in indices])
        y = np.concatenate([datasets[i][1] for i in indices])
        model = XGBClassifier(**model_params, verbosity=0)
        model.fit(X, y)
        preds = model.predict_proba(validation_X)[:, 1]
        return roc_auc_score(validation_y, preds)

    return v
