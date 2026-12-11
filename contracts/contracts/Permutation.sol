// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice The permutations of committed-seed TMC-Shapley, derived on-chain.
///
/// Mirrors oracle/shapley/tmc_shapley.py exactly. Fisher-Yates, drawing each
/// swap from keccak256(seed, round, i). The oracle used Python's Mersenne
/// Twister, which no contract can reproduce, so the chain had to take the
/// oracle's word for which contributor a trace step belonged to; a keccak draw
/// is the same arithmetic everywhere.
library Permutation {
    /// @dev The whole permutation for one Monte Carlo round. O(n) and only ever
    /// called with a round's contributor count, which ContributorRegistry caps
    /// in practice at the number of addresses that staked.
    function shuffle(bytes32 seed, uint256 round, uint256 n) internal pure returns (uint256[] memory perm) {
        perm = new uint256[](n);
        for (uint256 i = 0; i < n; i++) {
            perm[i] = i;
        }
        for (uint256 i = n; i > 1; i--) {
            uint256 j = uint256(keccak256(abi.encode(seed, round, i - 1))) % i;
            (perm[i - 1], perm[j]) = (perm[j], perm[i - 1]);
        }
    }

    /// @notice Which contributor sits at `position` in this round's permutation.
    function at(bytes32 seed, uint256 round, uint256 n, uint256 position) internal pure returns (uint256) {
        require(position < n, "Permutation: position out of range");
        return shuffle(seed, round, n)[position];
    }

    /// @notice Where `contributor` sits in this round's permutation.
    function positionOf(bytes32 seed, uint256 round, uint256 n, uint256 contributor)
        internal
        pure
        returns (uint256)
    {
        require(contributor < n, "Permutation: contributor out of range");
        uint256[] memory perm = shuffle(seed, round, n);
        for (uint256 i = 0; i < n; i++) {
            if (perm[i] == contributor) return i;
        }
        revert("Permutation: contributor not in permutation");
    }
}
