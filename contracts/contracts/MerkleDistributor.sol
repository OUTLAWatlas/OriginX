// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";
import "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @notice Gas-efficient Shapley reward distribution: one on-chain root,
/// contributors claim independently at their own pace. Rewards below
/// DUST_THRESHOLD are never posted at all -- see doc's dust-pooling
/// contribution; poolDust() (sweeping unclaimed dust to a dev fund) isn't
/// built yet since there's no reward pool large enough to need it.
contract MerkleDistributor {
    IERC20 public immutable rewardToken;
    address public immutable operator;

    bytes32 public merkleRoot;
    uint256 public constant DUST_THRESHOLD = 0.001 ether; // in reward-token base units
    mapping(address => bool) public claimed;

    event DistributionPosted(bytes32 merkleRoot);
    event RewardClaimed(address indexed contributor, uint256 amount);

    constructor(address _rewardToken, address _operator) {
        rewardToken = IERC20(_rewardToken);
        operator = _operator;
    }

    function postDistribution(bytes32 _merkleRoot) external {
        require(msg.sender == operator, "MerkleDistributor: not operator");
        require(merkleRoot == bytes32(0), "MerkleDistributor: already posted");
        merkleRoot = _merkleRoot;
        emit DistributionPosted(_merkleRoot);
    }

    function claimReward(uint256 amount, bytes32[] calldata merkleProof) external {
        require(merkleRoot != bytes32(0), "MerkleDistributor: not posted yet");
        require(!claimed[msg.sender], "MerkleDistributor: already claimed");
        require(amount >= DUST_THRESHOLD, "MerkleDistributor: amount below dust threshold");

        bytes32 leaf = keccak256(abi.encode(msg.sender, amount));
        require(MerkleProof.verify(merkleProof, merkleRoot, leaf), "MerkleDistributor: invalid proof");

        claimed[msg.sender] = true;
        require(rewardToken.transfer(msg.sender, amount), "MerkleDistributor: transfer failed");

        emit RewardClaimed(msg.sender, amount);
    }
}
