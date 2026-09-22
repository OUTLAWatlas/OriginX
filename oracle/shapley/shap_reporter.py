"""SHAP feature-attribution report (doc 8.2): lets contributors audit *why*
the final model -- and by extension their Shapley reward -- came out the way
it did, via a standard TreeExplainer over the trained ensemble.
"""

from __future__ import annotations

from typing import Dict, List, Optional


def shap_report(model, validation_X, feature_names: Optional[List[str]] = None, top_k: int = 3) -> Dict:
    import numpy as np
    import shap

    explainer = shap.TreeExplainer(model)
    shap_values = explainer.shap_values(validation_X)
    if isinstance(shap_values, list):  # some SHAP/XGBoost version combos return one array per class
        shap_values = shap_values[-1]
    shap_values = np.asarray(shap_values)

    mean_signed = shap_values.mean(axis=0)
    mean_abs = np.abs(shap_values).mean(axis=0)
    names = feature_names or [f"f{i}" for i in range(shap_values.shape[1])]

    order = list(np.argsort(-mean_abs)[:top_k])
    top_features = [
        {
            "feature": names[i],
            "mean_abs_shap": float(mean_abs[i]),
            "direction": "positive" if mean_signed[i] >= 0 else "negative",
        }
        for i in order
    ]

    return {
        "feature_importances": {names[i]: float(mean_abs[i]) for i in range(len(names))},
        "top_features": top_features,
    }
