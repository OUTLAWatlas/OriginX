"""Real UCI datasets for the evaluation (PRODUCT.md: the paper's empirical
claims need real data, not the synthetic draws development ran on).

Fetched once from the UCI repository and cached to disk, so a rerun is
reproducible and does not depend on the network staying up.
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, List, Tuple

import numpy as np
import pandas as pd

CACHE = Path(__file__).resolve().parent / "cache"

# UCI repository ids.
DATASETS = {
    "adult": 2,
    "credit_default": 350,
    "bank_marketing": 222,
}

# Each dataset encodes its positive class differently, and Adult's labels carry
# a trailing period in the half of the file that came from the test split.
POSITIVE_LABEL = {
    "adult": ">50K",
    "credit_default": 1,
    "bank_marketing": "yes",
}


@dataclass
class Dataset:
    name: str
    X: np.ndarray
    y: np.ndarray

    def __repr__(self) -> str:
        pos = float(self.y.mean())
        return f"<Dataset {self.name} n={len(self.y)} d={self.X.shape[1]} positive={pos:.1%}>"


def _normalise_labels(name: str, y_raw: pd.Series) -> np.ndarray:
    if y_raw.dtype == object:
        y_raw = y_raw.astype(str).str.strip().str.rstrip(".")
    positive = POSITIVE_LABEL[name]
    return (y_raw == positive).to_numpy().astype(int)


def load(name: str, max_rows: int = 8000, seed: int = 0) -> Dataset:
    """Loads a UCI dataset as numeric arrays XGBoost can train on.

    Subsampled by default: the evaluation trains thousands of models across
    permutations and K values, and the Shapley estimator's behaviour is what is
    under study here, not XGBoost's scaling.
    """
    if name not in DATASETS:
        raise KeyError(f"unknown dataset {name!r}; known: {sorted(DATASETS)}")

    CACHE.mkdir(parents=True, exist_ok=True)
    # CSV, not parquet: avoids a pyarrow dependency for what is just a cache.
    cached = CACHE / f"{name}.csv"

    if cached.exists():
        frame = pd.read_csv(cached)
    else:
        from ucimlrepo import fetch_ucirepo

        repo = fetch_ucirepo(id=DATASETS[name])
        frame = repo.data.features.copy()
        frame["__target__"] = _normalise_labels(name, repo.data.targets.iloc[:, 0])
        frame.to_csv(cached, index=False)

    y = frame["__target__"].to_numpy().astype(int)
    features = frame.drop(columns="__target__")

    # One-hot the categoricals; XGBoost needs numbers, and these datasets are
    # mostly categorical. Median-fill the rest rather than dropping rows, since
    # dropping would quietly change the class balance.
    features = pd.get_dummies(features, dummy_na=True)
    features = features.fillna(features.median(numeric_only=True))
    X = features.to_numpy(dtype=float)

    if max_rows and len(y) > max_rows:
        rng = np.random.default_rng(seed)
        keep = rng.choice(len(y), size=max_rows, replace=False)
        X, y = X[keep], y[keep]

    return Dataset(name=name, X=X, y=y)


def split_validation(ds: Dataset, n_validation: int = 1500, seed: int = 0) -> Tuple[Dataset, np.ndarray, np.ndarray]:
    """Holds out the validation set the Shapley utility is measured against."""
    rng = np.random.default_rng(seed)
    order = rng.permutation(len(ds.y))
    val_idx, train_idx = order[:n_validation], order[n_validation:]
    remaining = Dataset(name=ds.name, X=ds.X[train_idx], y=ds.y[train_idx])
    return remaining, ds.X[val_idx], ds.y[val_idx]


def partition(
    ds: Dataset,
    n_contributors: int,
    corruption: Dict[int, float] | None = None,
    seed: int = 0,
) -> List[Tuple[np.ndarray, np.ndarray]]:
    """Splits a dataset into contributor shards, optionally degrading some.

    `corruption` maps a contributor index to the fraction of its labels to flip.
    That gives the evaluation a ground truth to check against: a contributor
    whose labels are 40% noise should be valued below one whose labels are clean,
    and if Shapley does not recover that ordering, the estimator is the problem.
    """
    corruption = corruption or {}
    rng = np.random.default_rng(seed)
    order = rng.permutation(len(ds.y))
    shards = np.array_split(order, n_contributors)

    out = []
    for i, shard in enumerate(shards):
        X_i, y_i = ds.X[shard].copy(), ds.y[shard].copy()
        flip_rate = corruption.get(i, 0.0)
        if flip_rate > 0:
            n_flip = int(round(flip_rate * len(y_i)))
            flip_idx = rng.choice(len(y_i), size=n_flip, replace=False)
            y_i[flip_idx] = 1 - y_i[flip_idx]
        out.append((X_i, y_i))
    return out


def fingerprint(values) -> str:
    """Stable hash of a float sequence, for the determinism experiment."""
    arr = np.asarray(values, dtype=np.float64)
    return hashlib.sha256(arr.tobytes()).hexdigest()
