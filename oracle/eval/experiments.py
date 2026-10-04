"""The paper's empirical claims, each as a runnable experiment on real data.

Every claim OriginX makes is tested here against UCI datasets rather than the
synthetic draws development used, per PRODUCT.md's small-sample-rigor principle:
an empirical claim needs a sample size where signal dominates noise, not a seed
that happened to pass once.
"""

from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Dict

import numpy as np

from eval.datasets import Dataset, fingerprint, load, partition, split_validation
from shapley.exact_shapley import exact_shapley
from shapley.loo_filter import loo_screen
from shapley.quality_gate import standalone_quality_score
from shapley.tmc_shapley import make_xgboost_utility, tmc_shapley

RESULTS = Path(__file__).resolve().parent / "results"

# Small and fast on purpose: the estimator's behaviour is under study, not
# XGBoost's scaling, and exact Shapley costs 2^n utility evaluations.
MODEL_PARAMS = {"n_estimators": 20, "max_depth": 3, "learning_rate": 0.3}
SEED_HEX = "0x" + "a7" * 32


def save(name: str, payload: dict) -> Path:
    RESULTS.mkdir(parents=True, exist_ok=True)
    path = RESULTS / f"{name}.json"
    path.write_text(json.dumps(payload, indent=2))
    return path


def _utility_for(ds: Dataset, n_contributors: int, corruption: Dict[int, float], seed: int = 0):
    rest, val_X, val_y = split_validation(ds, seed=seed)
    shards = partition(rest, n_contributors, corruption=corruption, seed=seed)
    return make_xgboost_utility(shards, val_X, val_y, MODEL_PARAMS), shards, val_X, val_y


# --------------------------------------------------------------------------
# Claim 1: TMC-Shapley converges to exact Shapley as K grows.
# --------------------------------------------------------------------------
def convergence(dataset: str = "adult", n_contributors: int = 6, k_values=(2, 5, 10, 25, 50, 100)) -> dict:
    ds = load(dataset)
    utility, _, _, _ = _utility_for(ds, n_contributors, corruption={4: 0.3, 5: 0.5})

    t0 = time.perf_counter()
    exact = exact_shapley(n_contributors, utility, empty_value=0.5)
    exact_seconds = time.perf_counter() - t0

    rows = []
    for k in k_values:
        t0 = time.perf_counter()
        approx = tmc_shapley(SEED_HEX, n_contributors, utility, k_rounds=k, empty_value=0.5)
        seconds = time.perf_counter() - t0
        err = np.abs(np.array(approx) - np.array(exact))
        # Does the approximation at least rank contributors the way exact
        # Shapley does? The ranking is what the payout actually spends.
        rank_match = list(np.argsort(approx)) == list(np.argsort(exact))
        rows.append(
            {
                "k_rounds": k,
                "mean_abs_error": float(err.mean()),
                "max_abs_error": float(err.max()),
                "ranking_matches_exact": bool(rank_match),
                "seconds": round(seconds, 2),
                "values": [float(v) for v in approx],
            }
        )

    return {
        "dataset": dataset,
        "n_contributors": n_contributors,
        "exact": [float(v) for v in exact],
        "exact_seconds": round(exact_seconds, 2),
        "exact_utility_evaluations": 2**n_contributors,
        "rows": rows,
    }


# --------------------------------------------------------------------------
# Claim 2: a committed seed makes the computation byte-identical to rerun.
# --------------------------------------------------------------------------
def determinism(dataset: str = "credit_default", n_contributors: int = 5, repeats: int = 3) -> dict:
    ds = load(dataset)

    same_seed = []
    for _ in range(repeats):
        # Rebuild the utility each time, the way an independent verifier would:
        # fresh models, fresh training, nothing carried over between runs.
        utility, _, _, _ = _utility_for(ds, n_contributors, corruption={3: 0.4})
        values = tmc_shapley(SEED_HEX, n_contributors, utility, k_rounds=20, empty_value=0.5)
        same_seed.append({"fingerprint": fingerprint(values), "values": [float(v) for v in values]})

    other_seed_hex = "0x" + "b3" * 32
    utility, _, _, _ = _utility_for(ds, n_contributors, corruption={3: 0.4})
    other = tmc_shapley(other_seed_hex, n_contributors, utility, k_rounds=20, empty_value=0.5)

    prints = {run["fingerprint"] for run in same_seed}
    return {
        "dataset": dataset,
        "n_contributors": n_contributors,
        "repeats": repeats,
        "seed": SEED_HEX,
        "runs": same_seed,
        "all_identical": len(prints) == 1,
        "distinct_fingerprints": len(prints),
        "different_seed": {
            "seed": other_seed_hex,
            "fingerprint": fingerprint(other),
            "differs_from_committed_seed": fingerprint(other) != same_seed[0]["fingerprint"],
        },
    }


# --------------------------------------------------------------------------
# Claim 3: the valuation actually recovers data quality.
# --------------------------------------------------------------------------
def quality_recovery(datasets=("adult", "credit_default", "bank_marketing"), n_contributors: int = 6) -> dict:
    # Contributors 0-2 clean, 3-5 progressively noisier. If the valuation
    # measures anything real, the clean ones must outrank the corrupted ones.
    corruption = {3: 0.15, 4: 0.3, 5: 0.5}
    out = []

    for name in datasets:
        ds = load(name)
        utility, shards, val_X, val_y = _utility_for(ds, n_contributors, corruption=corruption)
        values = tmc_shapley(SEED_HEX, n_contributors, utility, k_rounds=30, empty_value=0.5)

        clean_idx = [i for i in range(n_contributors) if i not in corruption]
        noisy_idx = sorted(corruption)
        clean_mean = float(np.mean([values[i] for i in clean_idx]))
        noisy_mean = float(np.mean([values[i] for i in noisy_idx]))

        quality = [standalone_quality_score(shards[i], val_X, val_y, MODEL_PARAMS) for i in range(n_contributors)]

        # Does corruption severity order the noisy contributors as expected?
        noisy_values = [values[i] for i in noisy_idx]
        monotonic = all(noisy_values[i] >= noisy_values[i + 1] for i in range(len(noisy_values) - 1))

        out.append(
            {
                "dataset": name,
                "corruption": {str(k): v for k, v in corruption.items()},
                "shapley_values": [float(v) for v in values],
                "quality_scores": [round(float(q), 3) for q in quality],
                "clean_mean_shapley": clean_mean,
                "noisy_mean_shapley": noisy_mean,
                "clean_beats_noisy": clean_mean > noisy_mean,
                "worst_clean_beats_best_noisy": bool(
                    min(values[i] for i in clean_idx) > max(values[i] for i in noisy_idx)
                ),
                "noisy_values_decrease_with_corruption": bool(monotonic),
            }
        )

    return {"n_contributors": n_contributors, "results": out}
