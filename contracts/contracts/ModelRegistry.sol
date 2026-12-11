// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice Locks in an XGBoost ensemble's Merkle root and gas-safety bounds
/// before contributor registration opens, so all parties can audit the bounds
/// up front.
///
/// Scoped per round. The first version held a single model for the lifetime of
/// the deployment, which meant a second round needed a whole new deployment:
/// the oracle's rounds and the chain's could not correspond past round one.
contract ModelRegistry {
    struct ModelCommitment {
        bytes32 merkleRoot;
        uint256 nTrees;
        uint256 maxDepth;
        bool committed;
    }

    uint256 public constant MAX_TREES = 150;
    uint256 public constant MAX_DEPTH = 6;

    address public immutable operator;
    mapping(uint256 => ModelCommitment) public models;
    /// @notice keccak256(abi.encode(bytes32[] inputHashes, bytes labels)) of each
    /// round's held-out validation set. DisputeGame scores disputes against it.
    mapping(uint256 => bytes32) public validationHash;
    /// @notice Each contributor's summed marginal contribution over all K
    /// permutations, in ContributorRegistry's registration order, x1e6. The
    /// payout split is derived from these on-chain, so the operator does not
    /// get to assert it; DisputeGame can prove any one of them wrong.
    mapping(uint256 => int256[]) private _totals;

    event TotalsCommitted(uint256 indexed roundId, uint256 nContributors);
    event ValidationSetCommitted(uint256 indexed roundId, bytes32 validationHash);
    event ModelCommitted(uint256 indexed roundId, bytes32 merkleRoot, uint256 nTrees, uint256 maxDepth);

    constructor(address _operator) {
        operator = _operator;
    }

    /// @notice Write-once per round, in registration order.
    function commitTotals(uint256 roundId, int256[] calldata marginalTotals) external {
        require(msg.sender == operator, "ModelRegistry: not operator");
        require(_totals[roundId].length == 0, "ModelRegistry: totals already committed");
        require(marginalTotals.length > 0, "ModelRegistry: no totals");

        _totals[roundId] = marginalTotals;

        emit TotalsCommitted(roundId, marginalTotals.length);
    }

    function totals(uint256 roundId) external view returns (int256[] memory) {
        return _totals[roundId];
    }

    function total(uint256 roundId, uint256 contributor) external view returns (int256) {
        require(contributor < _totals[roundId].length, "ModelRegistry: no total for that contributor");
        return _totals[roundId][contributor];
    }

    function totalsCount(uint256 roundId) external view returns (uint256) {
        return _totals[roundId].length;
    }

    /// @notice Write-once: a validation set that could be swapped after the fact
    /// would let any claimed score be made to follow from it.
    function commitValidationSet(uint256 roundId, bytes32 hash) external {
        require(msg.sender == operator, "ModelRegistry: not operator");
        require(validationHash[roundId] == bytes32(0), "ModelRegistry: validation set already committed");
        require(hash != bytes32(0), "ModelRegistry: empty validation set");

        validationHash[roundId] = hash;

        emit ValidationSetCommitted(roundId, hash);
    }

    function commitModel(uint256 roundId, bytes32 merkleRoot, uint256 nTrees, uint256 maxDepth) external {
        require(msg.sender == operator, "ModelRegistry: not operator");
        require(!models[roundId].committed, "ModelRegistry: already committed");
        require(nTrees > 0 && nTrees <= MAX_TREES, "ModelRegistry: nTrees out of bounds");
        require(maxDepth > 0 && maxDepth <= MAX_DEPTH, "ModelRegistry: maxDepth out of bounds");

        models[roundId] = ModelCommitment(merkleRoot, nTrees, maxDepth, true);

        emit ModelCommitted(roundId, merkleRoot, nTrees, maxDepth);
    }

    /// @notice The committed model for a round, reverting if there is none.
    /// DisputeGame depends on this: reading an uncommitted round used to yield
    /// nTrees == 0, which silently collapsed the level-two bisection interval
    /// to [0, 0) and left the dispute unresolvable.
    function requireModel(uint256 roundId) external view returns (bytes32 merkleRoot, uint256 nTrees) {
        ModelCommitment storage m = models[roundId];
        require(m.committed, "ModelRegistry: no model committed for this round");
        return (m.merkleRoot, m.nTrees);
    }

    function isCommitted(uint256 roundId) external view returns (bool) {
        return models[roundId].committed;
    }
}
