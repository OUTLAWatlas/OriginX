"""Correctness check for committed-seed TMC-Shapley: determinism (Contribution 1)
and convergence vs brute-force exact Shapley (Contribution 8 / doc Risk 4).
"""

import numpy as np
import pytest

from shapley.exact_shapley import exact_shapley
from shapley.tmc_shapley import get_permutation, make_xgboost_utility, tmc_shapley

SEED = "0x" + "ab" * 32


def linear_utility(weights):
    """V(S) = sum(weights[i] for i in S). Additive, so exact Shapley(i) ==
    weights[i] exactly -- a known-answer test for the averaging logic itself."""

    def v(subset):
        return sum(weights[i] for i in subset)

    return v


def test_committed_seed_is_deterministic():
    utility = linear_utility([1.0, 2.0, 3.0, 4.0, 5.0, 6.0])
    run1 = tmc_shapley(SEED, 6, utility, k_rounds=50)
    run2 = tmc_shapley(SEED, 6, utility, k_rounds=50)
    assert run1 == run2  # same seed -> same permutations -> byte-identical output


def test_different_seeds_diverge():
    n = 6
    perm_a = get_permutation(int(SEED, 16) % 2**32, 0, n)
    perm_b = get_permutation((int(SEED, 16) + 1) % 2**32, 0, n)
    assert perm_a != perm_b


def test_converges_to_exact_shapley():
    weights = [1.0, 2.0, 3.0, 4.0, 5.0, 6.0]
    utility = linear_utility(weights)

    exact = exact_shapley(6, utility)
    approx = tmc_shapley(SEED, 6, utility, k_rounds=300)

    assert exact == pytest.approx(weights, abs=1e-9)
    assert approx == pytest.approx(exact, abs=0.01)


def test_null_player_gets_zero():
    weights = [1.0, 2.0, 0.0, 3.0]  # contributor 2 adds nothing
    approx = tmc_shapley(SEED, 4, linear_utility(weights), k_rounds=200)
    assert approx[2] == pytest.approx(0.0, abs=1e-9)


def test_real_xgboost_utility_matches_exact_shapley():
    """Slower end-to-end check: real XGBoost as V(S), matching the actual
    oracle pipeline, validated against brute force at n=5 (doc Risk 4)."""
    rng = np.random.default_rng(0)
    n = 5
    datasets = []
    for i in range(n):
        # Same decision boundary for everyone (keeps each contributor's own
        # labels balanced); later contributors are noisier, i.e. less useful.
        X = rng.normal(size=(30, 3))
        y = (X[:, 0] + X[:, 1] + rng.normal(scale=i * 0.5, size=30) > 0).astype(int)
        datasets.append((X, y))

    val_X = rng.normal(size=(60, 3))
    val_y = (val_X[:, 0] + val_X[:, 1] > 0).astype(int)

    model_params = dict(n_estimators=15, max_depth=3, learning_rate=0.3)
    utility = make_xgboost_utility(datasets, val_X, val_y, model_params)

    exact = exact_shapley(n, utility, empty_value=0.5)
    approx = tmc_shapley(SEED, n, utility, k_rounds=30, empty_value=0.5)

    # Real ML utility is noisier than the synthetic linear one; loosen tolerance.
    assert approx == pytest.approx(exact, abs=0.05)
