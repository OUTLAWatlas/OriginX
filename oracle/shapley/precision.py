"""How far a round's payout can still move, given the K it was computed at.

PROTOCOL.md s9b: committed-seed determinism makes a result reproducible, not
accurate. Two honest oracles running the same round at the same K with
different committed seeds produce different splits, and no dispute can separate
them, because both executed correctly. The only defence is to refuse to lock a
split computed at a K where that spread is large.

The estimate below comes from the evaluation (oracle/eval/, convergence.json),
which measured the gap between approximated and exact shareBps across K. It
fits gap ~ C/sqrt(K) to within 18%, which is the Monte Carlo rate theory
predicts, so the shape is trustworthy even though the constant is not
universal.

The constant was calibrated at n=6 contributors on Adult Income. It is a
planning heuristic for choosing and gating K, not a per-round guarantee: the
real spread depends on how separated that round's contributors actually are.
A round that wants a guarantee has to measure its own spread by rerunning
under several seeds, which costs K extra trainings per seed.
"""

from __future__ import annotations

import math

# Fitted on eval/results/convergence.json (n=6, Adult Income, 5 seeds per K).
BPS_GAP_CONSTANT = 4780.0

# Default tolerance for locking a split: the worst contributor's share should
# land within ~5% of the pool of what exact Shapley would have paid them.
DEFAULT_TOLERANCE_BPS = 500


def estimated_bps_gap(k_rounds: int) -> float:
    """Expected worst-contributor share gap vs exact Shapley, in basis points."""
    if k_rounds <= 0:
        raise ValueError("k_rounds must be positive")
    return BPS_GAP_CONSTANT / math.sqrt(k_rounds)


def minimum_k_for(tolerance_bps: float) -> int:
    """Smallest K whose estimated gap falls within the given tolerance."""
    if tolerance_bps <= 0:
        raise ValueError("tolerance_bps must be positive")
    return math.ceil((BPS_GAP_CONSTANT / tolerance_bps) ** 2)


def within_tolerance(k_rounds: int, tolerance_bps: float = DEFAULT_TOLERANCE_BPS) -> bool:
    return estimated_bps_gap(k_rounds) <= tolerance_bps
