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


def compute_share_bps(shapley_values: List[float]) -> List[int]:
    """Returns one integer bps share per contributor, summing to exactly 10000.

    Negative Shapley values are clipped to zero: a contributor whose data made
    the model worse is owed nothing, but must not claw value from the others.
    """
    clipped = [max(0.0, v) for v in shapley_values]
    total = sum(clipped)
    if total <= 0:
        raise ValueError("no contributor has a positive Shapley value; nothing to apportion")

    exact = [v / total * TOTAL_BPS for v in clipped]
    floors = [int(e) for e in exact]
    leftover = TOTAL_BPS - sum(floors)

    # Hand the leftover bps to the largest fractional remainders, biggest first.
    remainders = sorted(range(len(exact)), key=lambda i: exact[i] - floors[i], reverse=True)
    for i in remainders[:leftover]:
        floors[i] += 1

    return floors


def share_bps_by_address(addresses: List[str], shapley_values: List[float]) -> Tuple[List[str], List[int]]:
    """Pairs addresses with their bps, dropping zero shares.

    postShares rejects a zero share, and a contributor owed nothing has no
    reason to be in the round's payout loop on every future purchase.
    """
    if len(addresses) != len(shapley_values):
        raise ValueError("addresses and shapley_values must be the same length")

    bps = compute_share_bps(shapley_values)
    keep = [i for i, b in enumerate(bps) if b > 0]
    if not keep:
        raise ValueError("every share rounded to zero; the round is too small to apportion")

    if len(keep) == len(bps):
        return list(addresses), bps

    # Dropping zero-share entries would lose their bps, so re-apportion over
    # the survivors rather than posting a total below 10000.
    kept_addresses = [addresses[i] for i in keep]
    kept_values = [shapley_values[i] for i in keep]
    return kept_addresses, compute_share_bps(kept_values)


def shares_as_dict(addresses: List[str], bps: List[int]) -> Dict[str, int]:
    return dict(zip(addresses, bps))
