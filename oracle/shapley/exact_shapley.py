"""Brute-force exact Shapley value: O(2^n) utility evaluations via the
weighted-subset formula. Only tractable for small n -- used to validate
tmc_shapley's approximation, and later for the paper's convergence figure.
"""

from __future__ import annotations

import itertools
import math
from typing import Callable, Dict, List, Tuple

Utility = Callable[[List[int]], float]


def exact_shapley(n: int, utility: Utility, empty_value: float = 0.0) -> List[float]:
    cache: Dict[Tuple[int, ...], float] = {}

    def v(subset: List[int]) -> float:
        if not subset:
            return empty_value
        key = tuple(sorted(subset))
        if key not in cache:
            cache[key] = utility(list(key))
        return cache[key]

    values = [0.0] * n
    for i in range(n):
        rest = [j for j in range(n) if j != i]
        total = 0.0
        for r in range(len(rest) + 1):
            for subset in itertools.combinations(rest, r):
                s = list(subset)
                weight = math.factorial(len(s)) * math.factorial(n - len(s) - 1) / math.factorial(n)
                total += weight * (v(s + [i]) - v(s))
        values[i] = total

    return values
