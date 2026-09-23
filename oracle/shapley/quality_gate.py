"""Two-part admission gate (PROTOCOL.md s3, s6): a contribution must clear
BOTH a standalone quality score and the existing LOO redundancy check
(shapley.loo_filter.loo_screen) to enter a round's Shapley computation.

Kept as two separate checks on purpose. Using one order-biased number --
marginal AUC over whatever's currently in the pool -- to answer both "is
this good data" and "is this new information" unfairly rejects a top-tier
contribution that happens to arrive after the pool is already strong (little
room left to move an already-good AUC), even though the same data would
have looked great arriving first. Standalone quality doesn't have that bias:
it never looks at the existing pool at all.
"""

from __future__ import annotations

from typing import Optional, Tuple

from .tmc_shapley import make_xgboost_utility

AUTO_CARRY_BAR = 8.0  # a locked quality_score >= this auto-carries into future rounds
RELATIVE_GAIN = 2.5  # required improvement for a re-attempt: 25% of the 0-10 scale


def standalone_quality_score(dataset: Tuple, validation_X, validation_y, model_params: dict) -> float:
    """quality_score = 10 * AUC of a model trained on *only* this contribution,
    evaluated against the round's held-out validation set. One model training,
    independent of any other contributor's data or the order of submission.
    """
    utility = make_xgboost_utility([dataset], validation_X, validation_y, model_params)
    return 10.0 * utility([0])


def admission_bar(prior_locked_score: Optional[float]) -> float:
    """The quality_score a contribution must reach to be admitted.

    A first-time contributor (no prior locked score) just needs the absolute
    auto-carry bar. A re-attempt -- someone whose last locked score fell below
    that bar -- must *also* improve by at least 25% of the scale over their
    own last attempt. Whichever floor is stricter wins: someone at 5.0 needs
    8.0, not 7.5, since 7.5 doesn't clear the absolute bar either.
    """
    if prior_locked_score is None:
        return AUTO_CARRY_BAR
    return max(prior_locked_score + RELATIVE_GAIN, AUTO_CARRY_BAR)


def clears_admission_bar(quality_score: float, prior_locked_score: Optional[float]) -> bool:
    return quality_score >= admission_bar(prior_locked_score)


def auto_carries_forward(locked_score: float) -> bool:
    return locked_score >= AUTO_CARRY_BAR
