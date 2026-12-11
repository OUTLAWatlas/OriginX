"""The coalition utility in the form DisputeGame can check.

Each evaluation step commits the model trained on the coalition, that model's
prediction for every validation point, and the AUC of those predictions. All
three use the chain's integer arithmetic, so the chain recomputes them exactly:
a prediction is the fixed-point sum of the tree outputs (XGBoost's constant base
score is left out, which cannot change an AUC), and the score is AUC x 1e6,
floored.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from typing import List, Sequence, Tuple

import numpy as np
from eth_abi import encode
from web3 import Web3
from xgboost import XGBClassifier

from shapley.tree_serializer import FIXED_POINT, build_model_tree, encode_input_x, evaluate_tree_fixed_point

SCORE_SCALE = 1_000_000
# V(empty coalition) x SCORE_SCALE: a model with no data is a coin flip. Must
# match DisputeGame.EMPTY_SCORE and tmc_shapley's empty_value.
EMPTY_SCORE = 500_000
# DisputeGame.MAX_POINTS: scoring on-chain is quadratic in the set size.
MAX_POINTS = 256
# ModelRegistry.MAX_TREES / MAX_DEPTH.
MAX_TREES = 150
MAX_DEPTH = 6


@dataclass
class ValidationSet:
    inputs: List[bytes]  # encode_input_x per point
    input_hashes: List[bytes]
    labels: bytes  # one byte per point, 0 or 1
    commitment: bytes  # ModelRegistry.validationHash
    points_fixed: List[List[int]]


def commit_validation(X, y) -> ValidationSet:
    labels = [int(v) for v in y]
    if len(X) != len(labels):
        raise ValueError("validation X and y differ in length")
    if len(labels) > MAX_POINTS:
        raise ValueError(f"validation set has {len(labels)} points; disputes support at most {MAX_POINTS}")
    if set(labels) != {0, 1}:
        raise ValueError("validation labels must be 0 or 1, with both present")
    rows = [[float(v) for v in row] for row in X]
    inputs = [encode_input_x(row) for row in rows]
    hashes = [bytes(Web3.keccak(x)) for x in inputs]
    packed = bytes(labels)
    return ValidationSet(
        inputs=inputs,
        input_hashes=hashes,
        labels=packed,
        commitment=bytes(Web3.keccak(encode(["bytes32[]", "bytes"], [hashes, packed]))),
        points_fixed=[[int(round(v * FIXED_POINT)) for v in row] for row in rows],
    )


def auc_score(predictions: Sequence[int], labels: Sequence[int]) -> int:
    """Must match DisputeGame._auc: ties count half, result floored."""
    positives = np.array([p for p, y in zip(predictions, labels) if y == 1])
    negatives = np.sort([p for p, y in zip(predictions, labels) if y != 1])
    below = np.searchsorted(negatives, positives, side="left")
    below_or_tied = np.searchsorted(negatives, positives, side="right")
    half_wins = int(below.sum() + below_or_tied.sum())
    return half_wins * SCORE_SCALE // (2 * len(positives) * len(negatives))


@dataclass
class CoalitionRecord:
    score: int
    trees: List[dict]
    tree_hashes: List[bytes]
    model_root: bytes
    predictions: List[int]
    predictions_hash: bytes


def running_sums(trees: List[dict], point_fixed: List[int]) -> List[int]:
    """The model's total after each tree: what Level 2 bisects."""
    total, sums = 0, []
    for tree in trees:
        total += evaluate_tree_fixed_point(tree, point_fixed)
        sums.append(total)
    return sums


class VerifiableUtility:
    """Callable utility for tmc_shapley that keeps what each coalition committed.

    ponytail: one cached record per ordered coalition, in memory. Row order
    affects training, so order is part of the key. Spill to disk if n or K grow
    enough for the models to matter.
    """

    def __init__(self, datasets: Sequence[Tuple], validation: ValidationSet, model_params: dict):
        if model_params.get("n_estimators", 100) > MAX_TREES or model_params.get("max_depth", 6) > MAX_DEPTH:
            raise ValueError(f"disputes support at most {MAX_TREES} trees of depth {MAX_DEPTH}")
        self.datasets = datasets
        self.validation = validation
        self.model_params = model_params
        self.records: dict = {}

    def record(self, indices: Sequence[int]) -> CoalitionRecord:
        key = tuple(indices)
        if key not in self.records:
            X = np.vstack([self.datasets[i][0] for i in key])
            y = np.concatenate([self.datasets[i][1] for i in key])
            model = XGBClassifier(**self.model_params, verbosity=0)
            model.fit(X, y)
            trees = [json.loads(t) for t in model.get_booster().get_dump(dump_format="json")]
            predictions = [running_sums(trees, p)[-1] for p in self.validation.points_fixed]
            root, tree_hashes = build_model_tree(trees)
            self.records[key] = CoalitionRecord(
                score=auc_score(predictions, self.validation.labels),
                trees=trees,
                tree_hashes=[bytes(h) for h in tree_hashes],
                model_root=bytes(root),
                predictions=predictions,
                predictions_hash=bytes(Web3.keccak(encode(["int256[]"], [predictions]))),
            )
        return self.records[key]

    def __call__(self, indices: Sequence[int]) -> float:
        return self.record(indices).score / SCORE_SCALE if indices else EMPTY_SCORE / SCORE_SCALE
