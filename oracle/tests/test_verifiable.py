"""The oracle's score must be the one DisputeGame._auc recomputes, or an honest
oracle loses its own disputes."""

import numpy as np
import pytest
from sklearn.metrics import roc_auc_score

from shapley.verifiable import MAX_POINTS, auc_score, commit_validation


def test_auc_matches_the_chain_rule_ties_half_and_floored():
    assert auc_score([1, 1, 0], [1, 0, 0]) == 750_000
    assert auc_score([2, 1, 3], [1, 0, 0]) == 500_000
    assert auc_score([5, 1, 2, 3], [1, 0, 0, 0]) == 1_000_000


def test_auc_agrees_with_sklearn_to_the_floor():
    rng = np.random.default_rng(0)
    for _ in range(20):
        labels = [0, 1] + rng.integers(0, 2, size=40).tolist()
        preds = rng.integers(-5, 5, size=42).tolist()  # many ties on purpose
        assert abs(auc_score(preds, labels) / 1e6 - roc_auc_score(labels, preds)) < 1e-6


def test_validation_sets_the_chain_cannot_score_are_refused():
    with pytest.raises(ValueError, match="both present"):
        commit_validation([[0.0]] * 3, [1, 1, 1])
    with pytest.raises(ValueError, match="at most"):
        commit_validation([[0.0]] * (MAX_POINTS + 1), [0, 1] * ((MAX_POINTS + 1) // 2) + [0])
