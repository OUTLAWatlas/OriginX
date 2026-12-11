"""Deterministic synthetic data for an operator-authorized hosted demo."""

import json

import numpy as np
from xgboost import XGBClassifier


def synthetic_demo_round():
    rng = np.random.default_rng(20261212)
    train_X = rng.uniform(-2, 2, size=(128, 2))
    train_y = (train_X[:, 0] + train_X[:, 1] > 0).astype(int)
    model = XGBClassifier(
        n_estimators=4,
        max_depth=2,
        learning_rate=0.5,
        random_state=20261212,
        verbosity=0,
    )
    model.fit(train_X, train_y)
    trees = [json.loads(tree) for tree in model.get_booster().get_dump(dump_format="json")]

    validation_X = rng.uniform(-2, 2, size=(96, 2))
    validation_y = (validation_X[:, 0] + validation_X[:, 1] > 0).astype(int)
    return trees, validation_X, validation_y
