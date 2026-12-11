"""Convert Shapley values into basis-point shares for ModelMarketplace.postShares.

The contract requires the posted shares to sum to exactly 10000 bps. Naive
rounding doesn't: floor() loses up to n-1 bps and round() can overshoot, and
either one reverts the transaction. This uses largest-remainder (Hamilton)
apportionment, which distributes the leftover bps to whoever lost the most to
rounding, so the total is exactly 10000 by construction.
"""

from __future__ import annotations

from typing import Dict, List, Tuple

TOTAL_BPS = 10_000
# Shapley values reach the chain as integers x1e6 (DisputeGame.SCORE_SCALE).
SCORE_SCALE = 1_000_000


def compute_share_bps(totals: List[int]) -> List[int]:
    """Returns one integer bps share per contributor, summing to exactly 10000.

    Takes the integer marginal-contribution totals, not averaged Shapley values,
    and uses integer arithmetic throughout, because
    ModelMarketplace.derivedShares recomputes this on-chain from those same
    integers. Dividing by K first, or comparing float remainders, could order two
    near-equal contributors differently there and here.

    A negative total is clipped to zero: a contributor whose data made the model
    worse is owed nothing, but must not claw value from the others.
    """
    if any(t != int(t) for t in totals):
        raise ValueError("totals must be integers; scale fractional values by SCORE_SCALE first")
    weight = [max(0, int(t)) for t in totals]
    total = sum(weight)
    if total <= 0:
        raise ValueError("no contributor has a positive Shapley value; nothing to apportion")

    scaled = [w * TOTAL_BPS for w in weight]
    bps = [s // total for s in scaled]
    remainders = [s % total for s in scaled]

    # Hand the leftover bps to the largest remainders, ties to the lower index.
    for _ in range(TOTAL_BPS - sum(bps)):
        best = max(range(len(remainders)), key=lambda i: (remainders[i], -i))
        bps[best] += 1
        remainders[best] = 0

    return bps


def share_bps_by_address(addresses: List[str], totals: List[int]) -> Tuple[List[str], List[int]]:
    """Pairs addresses with their bps, dropping zero shares.

    postShares rejects a zero share, and a contributor owed nothing has no
    reason to be in the round's payout loop on every future purchase.
    """
    if len(addresses) != len(totals):
        raise ValueError("addresses and totals must be the same length")

    bps = compute_share_bps(totals)
    keep = [i for i, b in enumerate(bps) if b > 0]
    if not keep:
        raise ValueError("every share rounded to zero; the round is too small to apportion")

    # Dropping a zero share loses no bps, so the survivors still sum to 10000 --
    # and re-apportioning would no longer match what the contract derives.
    return [addresses[i] for i in keep], [bps[i] for i in keep]


def shares_as_dict(addresses: List[str], bps: List[int]) -> Dict[str, int]:
    return dict(zip(addresses, bps))
