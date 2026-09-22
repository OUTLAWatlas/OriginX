"""LOO pre-filter (Contribution 3): rejects an incoming dataset whose marginal
AUC contribution to the existing contributor pool falls below a threshold --
catching near-duplicate / noise-injected copies at O(1) model trainings,
before they ever enter the O(2^n) Shapley computation queue.
"""

from __future__ import annotations

from typing import List, Tuple

from .tmc_shapley import make_xgboost_utility


def loo_screen(
    new_dataset: Tuple,
    existing_datasets: List[Tuple],
    validation_X,
    validation_y,
    model_params: dict,
    threshold: float = 0.005,
) -> Tuple[bool, float]:
    """Returns (approved, marginal_auc). Two model trainings, not 2^n."""
    datasets = list(existing_datasets) + [new_dataset]
    utility = make_xgboost_utility(datasets, validation_X, validation_y, model_params)

    baseline = utility(list(range(len(existing_datasets))))
    augmented = utility(list(range(len(datasets))))
    marginal = augmented - baseline

    return marginal >= threshold, marginal
