// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice Locks in an XGBoost ensemble's Merkle root and gas-safety bounds before
/// contributor registration opens, so all parties can audit the bounds up front.
contract ModelRegistry {
    struct ModelCommitment {
        bytes32 merkleRoot;
        uint256 nTrees;
        uint256 maxDepth;
    }

    uint256 public constant MAX_TREES = 150;
    uint256 public constant MAX_DEPTH = 6;

    address public immutable operator;
    ModelCommitment public model;
    bool public modelLocked;

    event ModelCommitted(bytes32 merkleRoot, uint256 nTrees, uint256 maxDepth);

    constructor(address _operator) {
        operator = _operator;
    }

    function commitModel(bytes32 merkleRoot, uint256 nTrees, uint256 maxDepth) external {
        require(msg.sender == operator, "ModelRegistry: not operator");
        require(!modelLocked, "ModelRegistry: already committed");
        require(nTrees > 0 && nTrees <= MAX_TREES, "ModelRegistry: nTrees out of bounds");
        require(maxDepth > 0 && maxDepth <= MAX_DEPTH, "ModelRegistry: maxDepth out of bounds");

        model = ModelCommitment(merkleRoot, nTrees, maxDepth);
        modelLocked = true;

        emit ModelCommitted(merkleRoot, nTrees, maxDepth);
    }
}
