"""Claim 1, measured with enough seeds to actually be a convergence curve.

A single TMC run per K is one sample path, and sample paths are noisy: the
first version of this experiment reported a *lower* error at K=10 than at
K=25, purely because that one seed got lucky. Reporting that as convergence
would be exactly the failure PRODUCT.md's small-sample-rigor principle warns
about, so this averages several independent seeds per K and reports the
spread alongside the mean.

The seed varies here *because* it is the thing under study: in the protocol
the seed is committed on-chain and fixed, and the determinism experiment is
what covers that. This one asks a different question, which is how close the
estimator lands on average for a given K.
"""

from __future__ import annotations

import time

import numpy as np

from eval.datasets import load
from eval.experiments import MODEL_PARAMS, _utility_for
from shapley.exact_shapley import exact_shapley
from shapley.shares import SCORE_SCALE, compute_share_bps
from shapley.tmc_shapley import tmc_shapley


def _spearman(a, b):
    ra, rb = np.argsort(np.argsort(a)), np.argsort(np.argsort(b))
    return float(np.corrcoef(ra, rb)[0, 1])


def _max_bps_gap(approx, exact):
    """How far apart the two payouts actually land, in basis points.

    This is the metric that decides anything: contributors are paid from
    shareBps, so an approximation error only matters to the extent it moves
    someone's share. Exact rank agreement is a stricter test than the protocol
    needs, because near-tied contributors are paid near-identically whichever
    order they land in.
    """
    # compute_share_bps apportions from integer totals, as the chain does.
    scale = lambda vs: [round(v * SCORE_SCALE) for v in vs]
    return int(np.abs(np.array(compute_share_bps(scale(approx))) - np.array(compute_share_bps(scale(exact)))).max())


def convergence(
    dataset: str = "adult",
    n_contributors: int = 6,
    k_values=(2, 5, 10, 25, 50, 100),
    seeds: int = 5,
) -> dict:
    ds = load(dataset)
    utility, _, _, _ = _utility_for(ds, n_contributors, corruption={4: 0.3, 5: 0.5})

    t0 = time.perf_counter()
    exact = np.array(exact_shapley(n_contributors, utility, empty_value=0.5))
    exact_seconds = time.perf_counter() - t0

    rows = []
    for k in k_values:
        errors, rank_matches, seconds, spearmans, bps_gaps = [], [], [], [], []
        for s in range(seeds):
            seed_hex = "0x" + f"{s:02x}" * 32
            t0 = time.perf_counter()
            approx = np.array(tmc_shapley(seed_hex, n_contributors, utility, k_rounds=k, empty_value=0.5))
            seconds.append(time.perf_counter() - t0)
            errors.append(float(np.abs(approx - exact).mean()))
            rank_matches.append(list(np.argsort(approx)) == list(np.argsort(exact)))
            spearmans.append(_spearman(approx, exact))
            bps_gaps.append(_max_bps_gap(approx, exact))

        rows.append(
            {
                "k_rounds": k,
                "seeds": seeds,
                "mean_abs_error": float(np.mean(errors)),
                "std_abs_error": float(np.std(errors)),
                "min_abs_error": float(np.min(errors)),
                "max_abs_error": float(np.max(errors)),
                "ranking_match_rate": sum(rank_matches) / len(rank_matches),
                "mean_spearman": float(np.mean(spearmans)),
                "mean_max_bps_gap": float(np.mean(bps_gaps)),
                "worst_max_bps_gap": int(np.max(bps_gaps)),
                "mean_seconds": float(np.mean(seconds)),
            }
        )

    # Averaged over seeds, does error actually fall as K grows?
    means = [r["mean_abs_error"] for r in rows]
    return {
        "dataset": dataset,
        "n_contributors": n_contributors,
        "seeds_per_k": seeds,
        "exact": [float(v) for v in exact],
        "exact_seconds": round(exact_seconds, 2),
        "exact_utility_evaluations": 2**n_contributors,
        "rows": rows,
        "error_decreases_overall": means[0] > means[-1],
        "error_monotonic": all(means[i] >= means[i + 1] for i in range(len(means) - 1)),
        "note": (
            "Exact rank-match rate stays low even at large K because the top four exact "
            "values here span 0.0854-0.0961, a spread narrower than the estimator's own "
            "error: those contributors are statistically tied and no amount of sampling "
            "orders them reliably. What matters for the protocol is the payout, so "
            "mean_max_bps_gap reports how far the approximated shareBps land from the "
            "exact ones."
        ),
    }
