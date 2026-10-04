"""Reproduce every empirical claim in the paper, end to end.

    python -m eval.run_all              # all experiments, then figures
    python -m eval.run_all --figures    # redraw from existing results only

The gas benchmark is not here: it needs a chain, so it runs separately with
    npx hardhat run scripts/bench-gas.js --network hardhat
from contracts/, and writes into this package's results/ directory.
"""

from __future__ import annotations

import argparse
import time

from eval import experiments as E
from eval import figures as F
from eval.experiments_convergence import convergence
from eval.experiments_loo import loo_separation

EXPERIMENTS = [
    ("determinism", E.determinism),
    ("loo_separation", loo_separation),
    ("quality_recovery", E.quality_recovery),
    ("convergence", convergence),  # slowest, so last
]


def run_experiments() -> None:
    for name, fn in EXPERIMENTS:
        print(f"running {name} ...", end=" ", flush=True)
        t0 = time.perf_counter()
        payload = fn()
        path = E.save(name, payload)
        print(f"{time.perf_counter() - t0:.0f}s -> {path.name}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--figures", action="store_true", help="skip experiments, redraw from saved results")
    args = parser.parse_args()

    if not args.figures:
        run_experiments()

    print("\ndrawing figures ...")
    for path in F.draw_all():
        print(f"  {path}")


if __name__ == "__main__":
    main()
