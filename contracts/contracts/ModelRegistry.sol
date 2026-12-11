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

    event ValidationSetCommitted(uint256 indexed roundId, bytes32 validationHash);
    event ModelCommitted(uint256 indexed roundId, bytes32 merkleRoot, uint256 nTrees, uint256 maxDepth);

    constructor(address _operator) {
        operator = _operator;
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
