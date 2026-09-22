"""Convert Shapley value estimates into proportional token reward amounts."""

from __future__ import annotations

from typing import List


def compute_reward_amounts(shapley_values: List[float], total_reward_wei: int) -> List[int]:
    clipped = [max(0.0, v) for v in shapley_values]
    total = sum(clipped)
    if total <= 0:
        return [0] * len(clipped)
    return [int(v / total * total_reward_wei) for v in clipped]
