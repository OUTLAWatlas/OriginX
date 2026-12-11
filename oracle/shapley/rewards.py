"""Convert Shapley value estimates into proportional token reward amounts."""

from __future__ import annotations

from fractions import Fraction
from typing import List


def compute_reward_amounts(shapley_values: List[float], total_reward_wei: int) -> List[int]:
    # Exact arithmetic: in floats the amounts can sum to more than the pool at
    # wei scale, and the last claim then fails.
    clipped = [Fraction(max(0.0, v)) for v in shapley_values]
    total = sum(clipped)
    if total <= 0:
        return [0] * len(clipped)
    return [int(v * total_reward_wei / total) for v in clipped]
