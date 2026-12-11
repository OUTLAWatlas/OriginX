// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "./Permutation.sol";

/// @notice Exposes Permutation's internal functions so the tests can check them
/// against the oracle's Python and the fixture's JavaScript directly. Three
/// implementations of one shuffle have to agree exactly, and a dispute that
/// fails because they do not is a confusing place to find that out.
contract PermutationHarness {
    function shuffle(bytes32 seed, uint256 round, uint256 n) external pure returns (uint256[] memory) {
        return Permutation.shuffle(seed, round, n);
    }

    function at(bytes32 seed, uint256 round, uint256 n, uint256 position) external pure returns (uint256) {
        return Permutation.at(seed, round, n, position);
    }

    function positionOf(bytes32 seed, uint256 round, uint256 n, uint256 contributor)
        external
        pure
        returns (uint256)
    {
        return Permutation.positionOf(seed, round, n, contributor);
    }
}
