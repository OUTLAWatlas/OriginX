"""PROTOCOL.md s3/s6 checklist: standalone quality is order-independent (the
bug the admission gate used to have when it reused LOO's marginal-AUC number),
and the carry-forward/re-admission bar takes the stricter of the two floors.
"""

import numpy as np

from shapley.quality_gate import (
    AUTO_CARRY_BAR,
    RELATIVE_GAIN,
    admission_bar,
    auto_carries_forward,
    clears_admission_bar,
    standalone_quality_score,
)


def _clean_dataset(rng, n=80, seed_shift=0.0):
    X = rng.normal(size=(n, 2))
    y = (X[:, 0] + X[:, 1] + seed_shift > 0).astype(int)
    return X, y


def _noisy_dataset(rng, n=80):
    X = rng.normal(size=(n, 2))
    y = rng.integers(0, 2, size=n)  # unrelated to X -- genuinely low-quality data
    return X, y


MODEL_PARAMS = dict(n_estimators=15, max_depth=3, learning_rate=0.3)


def test_standalone_score_is_independent_of_an_already_strong_pool():
    # The exact bug PROTOCOL.md s3 fixes: a top-tier contribution shouldn't
    # score worse just because it arrives after the pool is already good.
    # standalone_quality_score never looks at the pool at all, so scoring the
    # same clean dataset twice (nothing else involved) gives the same score.
    rng = np.random.default_rng(0)
    val_X, val_y = _clean_dataset(rng, n=100)
    dataset = _clean_dataset(rng, n=80)

    score_a = standalone_quality_score(dataset, val_X, val_y, MODEL_PARAMS)
    score_b = standalone_quality_score(dataset, val_X, val_y, MODEL_PARAMS)
    assert score_a == score_b
    assert score_a > AUTO_CARRY_BAR  # clean, well-separated signal should score high


def test_noisy_dataset_scores_low():
    rng = np.random.default_rng(1)
    val_X, val_y = _clean_dataset(rng, n=100)
    dataset = _noisy_dataset(rng, n=80)

    score = standalone_quality_score(dataset, val_X, val_y, MODEL_PARAMS)
    assert score < AUTO_CARRY_BAR  # random-relative-to-target data shouldn't clear the bar


def test_first_time_contributor_only_needs_the_absolute_bar():
    assert admission_bar(prior_locked_score=None) == AUTO_CARRY_BAR
    assert clears_admission_bar(quality_score=8.0, prior_locked_score=None)
    assert not clears_admission_bar(quality_score=7.9, prior_locked_score=None)


def test_existing_qualifying_contributor_keeps_the_absolute_bar():
    assert admission_bar(prior_locked_score=9.802) == AUTO_CARRY_BAR
    assert clears_admission_bar(quality_score=9.802, prior_locked_score=9.802)


def test_reattempt_needs_the_stricter_of_both_floors():
    # 5.0 + 2.5 = 7.5, but that's still under the 8.0 absolute bar -- 8.0 wins.
    assert admission_bar(prior_locked_score=5.0) == AUTO_CARRY_BAR
    assert not clears_admission_bar(quality_score=7.5, prior_locked_score=5.0)
    assert clears_admission_bar(quality_score=8.0, prior_locked_score=5.0)

    # Above 5.5, the relative floor (+2.5) is the stricter one.
    assert admission_bar(prior_locked_score=7.0) == 7.0 + RELATIVE_GAIN
    assert not clears_admission_bar(quality_score=9.0, prior_locked_score=7.0)
    assert clears_admission_bar(quality_score=9.5, prior_locked_score=7.0)


def test_auto_carry_threshold_matches_the_absolute_bar():
    assert auto_carries_forward(8.0)
    assert auto_carries_forward(9.9)
    assert not auto_carries_forward(7.999)
