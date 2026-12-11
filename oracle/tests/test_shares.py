"""ModelMarketplace.postShares reverts unless the shares sum to exactly 10000
bps, so that invariant is what these tests hammer -- including the rounding
cases where naive floor() or round() would silently produce 9999 or 10001.
"""

import pytest

from shapley.shares import SCORE_SCALE, TOTAL_BPS, compute_share_bps, share_bps_by_address

# Marginal totals reach these functions as integers x1e6, as they do on-chain.
M = SCORE_SCALE

A = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"
B = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"
C = "0x90F79bf6EB2c4f870365E785982E1f101E93b906"


def test_even_split_is_exact():
    assert compute_share_bps([M, M]) == [5000, 5000]
    assert sum(compute_share_bps([M, M, M, M])) == TOTAL_BPS


def test_thirds_still_sum_to_total():
    # 10000/3 = 3333.33..., the classic case where three floors give 9999.
    bps = compute_share_bps([M, M, M])
    assert sum(bps) == TOTAL_BPS
    assert sorted(bps) == [3333, 3333, 3334]


def test_many_contributors_with_ugly_remainders_sum_to_total():
    for n in range(2, 40):
        bps = compute_share_bps([M] * n)
        assert sum(bps) == TOTAL_BPS, f"n={n} did not sum to {TOTAL_BPS}"
        assert all(b > 0 for b in bps)


def test_leftover_goes_to_the_largest_remainders():
    # 0.5/0.3/0.2 scaled: exact bps are 5000/3000/2000, no remainder at all.
    assert compute_share_bps([M // 2, 3 * M // 10, M // 5]) == [5000, 3000, 2000]

    # Uneven values that do leave a remainder.
    bps = compute_share_bps([7 * M // 10, M // 5, 1001 * M // 10000])
    assert sum(bps) == TOTAL_BPS


def test_negative_shapley_values_are_clipped_not_subtracted():
    bps = compute_share_bps([M, -M // 2, M])
    assert sum(bps) == TOTAL_BPS
    assert bps[1] == 0  # harmful contribution earns nothing
    assert bps[0] == bps[2] == 5000  # and doesn't inflate or deflate the others


def test_all_non_positive_is_an_error_not_a_silent_zero_split():
    with pytest.raises(ValueError):
        compute_share_bps([0, -M])


def test_zero_share_addresses_are_dropped_and_remainder_reapportioned():
    addresses, bps = share_bps_by_address([A, B, C], [M, -M // 2, M])
    assert addresses == [A, C]
    assert bps == [5000, 5000]
    assert sum(bps) == TOTAL_BPS


def test_address_and_value_length_mismatch_is_rejected():
    with pytest.raises(ValueError):
        share_bps_by_address([A, B], [M])


def test_duplicate_addresses_are_not_collapsed():
    # Two registrations from the same address must each keep their own share
    # rather than one silently swallowing the other.
    addresses, bps = share_bps_by_address([A, A], [M, 3 * M])
    assert addresses == [A, A]
    assert bps == [2500, 7500]
