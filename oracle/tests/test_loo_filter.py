"""Doc Section 21.2 checklist for the LOO pre-filter, plus the noise-injection
resistance claim from Section 4 / Attack Vector 3.

Uses a reasonably-populated existing pool (not a single dataset) -- with only
one existing dataset, adding *any* second dataset reduces overfitting
variance and can raise validation AUC regardless of redundancy, which would
test small-sample noise rather than the filter itself.
"""

import numpy as np

from shapley.loo_filter import loo_screen

MODEL_PARAMS = dict(n_estimators=15, max_depth=3, learning_rate=0.3)


def _balanced_dataset(rng, n=80, noise=0.0, seed_shift=0.0):
    X = rng.normal(size=(n, 2))
    y = (X[:, 0] + X[:, 1] + seed_shift + rng.normal(scale=noise, size=n) > 0).astype(int)
    return X, y


def _populated_pool(rng, k=4, n=80):
    return [_balanced_dataset(rng, n=n) for _ in range(k)]


def test_high_quality_unique_dataset_is_approved():
    rng = np.random.default_rng(0)
    # a noisy existing pool (weak baseline) so a clean, on-task dataset has
    # visible room to help -- an already-saturated pool can't be improved by
    # *any* addition, which would test pool size rather than data quality.
    existing = [_balanced_dataset(rng, n=60, noise=2.0) for _ in range(2)]
    val_X, val_y = _balanced_dataset(rng, n=100)
    new_X, new_y = _balanced_dataset(rng, n=80)  # clean, same rule validation measures

    approved, marginal = loo_screen(
        (new_X, new_y), existing, val_X, val_y, MODEL_PARAMS, threshold=0.005
    )
    assert approved
    assert marginal >= 0.005


def test_noise_injected_copy_of_pool_data_is_rejected():
    rng = np.random.default_rng(1)
    existing = _populated_pool(rng)
    val_X, val_y = _balanced_dataset(rng, n=100)

    original_X, original_y = existing[0]
    noisy_X = original_X + rng.normal(scale=0.01, size=original_X.shape)  # trivial noise, same labels

    approved, marginal = loo_screen(
        (noisy_X, original_y), existing, val_X, val_y, MODEL_PARAMS, threshold=0.005
    )
    assert not approved
    assert marginal < 0.005


def test_completely_redundant_dataset_is_rejected():
    rng = np.random.default_rng(2)
    existing = _populated_pool(rng)
    val_X, val_y = _balanced_dataset(rng, n=100)
    dup_X, dup_y = existing[0]

    approved, marginal = loo_screen((dup_X.copy(), dup_y.copy()), existing, val_X, val_y, MODEL_PARAMS)
    assert not approved
    assert marginal < 0.005


def test_empty_existing_pool_still_evaluates():
    rng = np.random.default_rng(3)
    val_X, val_y = _balanced_dataset(rng, n=100)
    new_X, new_y = _balanced_dataset(rng, n=80)

    approved, marginal = loo_screen((new_X, new_y), [], val_X, val_y, MODEL_PARAMS, threshold=0.0)
    assert isinstance(approved, bool)
    assert isinstance(marginal, float)
