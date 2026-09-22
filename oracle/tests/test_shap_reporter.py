import numpy as np
from xgboost import XGBClassifier

from shapley.shap_reporter import shap_report


def test_dominant_feature_ranks_first():
    rng = np.random.default_rng(0)
    X = rng.normal(size=(200, 3))
    # f0 drives the label strongly; f1 weakly; f2 is pure noise.
    y = (3.0 * X[:, 0] + 0.2 * X[:, 1] + rng.normal(scale=0.1, size=200) > 0).astype(int)

    model = XGBClassifier(n_estimators=30, max_depth=3, verbosity=0)
    model.fit(X, y)

    report = shap_report(model, X, feature_names=["income", "age", "noise"], top_k=2)

    assert report["top_features"][0]["feature"] == "income"
    assert len(report["top_features"]) == 2
    assert set(report["feature_importances"].keys()) == {"income", "age", "noise"}
    assert report["feature_importances"]["income"] > report["feature_importances"]["noise"]
