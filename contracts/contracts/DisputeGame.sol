// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";
import "./TreeTraversal.sol";
import "./ModelRegistry.sol";

/// @notice Two-level bisection dispute game: narrows a contested Shapley evaluation
/// step (Level 1) down to a single contested XGBoost tree (Level 2), then verifies
/// that one tree's traversal on-chain instead of re-executing the full computation.
contract DisputeGame {
    enum GameState {
        AWAITING_L1,
        L1_BISECTING,
        AWAITING_L2_COMMIT,
        L2_BISECTING,
        AWAITING_TREE_PROOF,
        RESOLVED_CHALLENGER_WINS,
        RESOLVED_ORACLE_WINS
    }

    /// @notice Same bisection mechanics resolve either kind -- both are just "is
    /// this claimed Shapley-derived value correct." Only the remedy differs, and
    /// that's applied by the caller (oracle for PROVIDER, ModelMarketplace for
    /// BUYER), not by this contract. See PROTOCOL.md s7.
    enum DisputeKind {
        PROVIDER,
        BUYER
    }

    struct Dispute {
        address challenger;
        address oracle;
        bytes32 evalTraceMerkleRoot;
        uint256 l1Lo;
        uint256 l1Hi;
        bytes32 partialSumMerkleRoot;
        uint256 l2Lo;
        uint256 l2Hi;
        uint256 isolatedTreeIdx;
        bytes32 inputXHash;
        uint256 deadline;
        uint256 challengerBond;
        uint256 oracleBond;
        GameState state;
        DisputeKind kind;
    }

    ModelRegistry public immutable modelRegistry;
    uint256 public disputeCount;
    mapping(uint256 => Dispute) public disputes;

    uint256 public constant ROUND_DURATION = 2 days;
    uint256 public constant MIN_BOND = 0.01 ether;

    event DisputeInitiated(uint256 indexed disputeId, address challenger, DisputeKind kind);
    event L1Bisected(uint256 indexed disputeId, uint256 lo, uint256 hi);
    event L1Converged(uint256 indexed disputeId, uint256 disputedStep);
    event L2Committed(uint256 indexed disputeId, bytes32 partialSumRoot);
    event L2Bisected(uint256 indexed disputeId, uint256 lo, uint256 hi);
    event L2Converged(uint256 indexed disputeId, uint256 isolatedTreeIdx);
    event DisputeResolved(uint256 indexed disputeId, address winner, string reason);

    constructor(address _modelRegistry) {
        modelRegistry = ModelRegistry(_modelRegistry);
    }

    function initiateDispute(bytes32 evalTraceMerkleRoot, uint256 totalEvalSteps, DisputeKind kind)
        external
        payable
        returns (uint256 disputeId)
    {
        require(msg.value >= MIN_BOND, "DisputeGame: insufficient challenger bond");
        require(totalEvalSteps > 0, "DisputeGame: empty trace");

        disputeId = ++disputeCount;
        Dispute storage d = disputes[disputeId];
        d.challenger = msg.sender;
        d.evalTraceMerkleRoot = evalTraceMerkleRoot;
        d.l1Hi = totalEvalSteps;
        d.deadline = block.timestamp + ROUND_DURATION;
        d.challengerBond = msg.value;
        d.state = GameState.AWAITING_L1;
        d.kind = kind;

        emit DisputeInitiated(disputeId, msg.sender, kind);
    }

    /// @notice Narrow, stable view for other contracts (e.g. ModelMarketplace) to
    /// check a dispute's outcome without depending on the full Dispute field layout.
    function disputeChallengerAndState(uint256 disputeId) external view returns (address challenger, GameState state) {
        Dispute storage d = disputes[disputeId];
        return (d.challenger, d.state);
    }

    function respondToDispute(uint256 disputeId) external payable {
        Dispute storage d = disputes[disputeId];
        require(d.state == GameState.AWAITING_L1, "DisputeGame: wrong state");
        require(msg.value >= MIN_BOND, "DisputeGame: insufficient oracle bond");

        d.oracle = msg.sender;
        d.oracleBond = msg.value;
        d.state = GameState.L1_BISECTING;
        d.deadline = block.timestamp + ROUND_DURATION;
    }

    /// @dev tupleHashAtMid is the committed hash of the evaluation tuple at `midpoint`;
    /// this only proves which step is being isolated, not yet its correctness.
    function bisectL1(
        uint256 disputeId,
        uint256 midpoint,
        bytes32 tupleHashAtMid,
        bytes32[] calldata merkleProof,
        bool challengerDisputesLeft
    ) external {
        Dispute storage d = disputes[disputeId];
        require(d.state == GameState.L1_BISECTING, "DisputeGame: wrong state");
        require(msg.sender == d.challenger || msg.sender == d.oracle, "DisputeGame: not a party");
        require(block.timestamp <= d.deadline, "DisputeGame: round timed out");
        require(midpoint > d.l1Lo && midpoint < d.l1Hi, "DisputeGame: midpoint out of range");

        bytes32 leaf = keccak256(abi.encode(midpoint, tupleHashAtMid));
        require(MerkleProof.verify(merkleProof, d.evalTraceMerkleRoot, leaf), "DisputeGame: invalid trace proof");

        if (challengerDisputesLeft) {
            d.l1Hi = midpoint;
        } else {
            d.l1Lo = midpoint;
        }
        d.deadline = block.timestamp + ROUND_DURATION;

        if (d.l1Hi - d.l1Lo == 1) {
            d.state = GameState.AWAITING_L2_COMMIT;
            emit L1Converged(disputeId, d.l1Lo);
        } else {
            emit L1Bisected(disputeId, d.l1Lo, d.l1Hi);
        }
    }

    function commitL2(uint256 disputeId, bytes32 partialSumMerkleRoot, bytes32 inputXHash) external {
        Dispute storage d = disputes[disputeId];
        require(d.state == GameState.AWAITING_L2_COMMIT, "DisputeGame: wrong state");
        require(msg.sender == d.oracle, "DisputeGame: only oracle");

        (, uint256 nTrees,) = modelRegistry.model();

        d.partialSumMerkleRoot = partialSumMerkleRoot;
        d.l2Hi = nTrees;
        d.inputXHash = inputXHash;
        d.state = GameState.L2_BISECTING;
        d.deadline = block.timestamp + ROUND_DURATION;

        emit L2Committed(disputeId, partialSumMerkleRoot);
    }

    function bisectL2(
        uint256 disputeId,
        uint256 midpoint,
        int256 partialSumAtMid,
        bytes32[] calldata merkleProof,
        bool challengerDisputesLeft
    ) external {
        Dispute storage d = disputes[disputeId];
        require(d.state == GameState.L2_BISECTING, "DisputeGame: wrong state");
        require(msg.sender == d.challenger || msg.sender == d.oracle, "DisputeGame: not a party");
        require(block.timestamp <= d.deadline, "DisputeGame: round timed out");
        require(midpoint > d.l2Lo && midpoint < d.l2Hi, "DisputeGame: midpoint out of range");

        bytes32 leaf = keccak256(abi.encode(midpoint, partialSumAtMid));
        require(
            MerkleProof.verify(merkleProof, d.partialSumMerkleRoot, leaf), "DisputeGame: invalid partial sum proof"
        );

        if (challengerDisputesLeft) {
            d.l2Hi = midpoint;
        } else {
            d.l2Lo = midpoint;
        }
        d.deadline = block.timestamp + ROUND_DURATION;

        if (d.l2Hi - d.l2Lo == 1) {
            d.isolatedTreeIdx = d.l2Lo;
            d.state = GameState.AWAITING_TREE_PROOF;
            emit L2Converged(disputeId, d.l2Lo);
        } else {
            emit L2Bisected(disputeId, d.l2Lo, d.l2Hi);
        }
    }

    /// @dev Terminal step: replay exactly one tree on-chain and compare against what
    /// the oracle claims that tree contributes. This is the ~96k-gas payoff of the
    /// whole bisection: one tree traversal instead of the full ensemble.
    function submitTreeProof(
        uint256 disputeId,
        bytes calldata treeParams,
        bytes32[] calldata modelMerkleProof,
        bytes calldata inputX,
        int256 claimedPartialSumDelta
    ) external {
        Dispute storage d = disputes[disputeId];
        require(d.state == GameState.AWAITING_TREE_PROOF, "DisputeGame: wrong state");
        require(block.timestamp <= d.deadline, "DisputeGame: round timed out");
        require(keccak256(inputX) == d.inputXHash, "DisputeGame: input mismatch");

        bytes32 treeHash = keccak256(treeParams);
        bytes32 treeLeaf = keccak256(abi.encode(d.isolatedTreeIdx, treeHash));
        (bytes32 modelRoot,,) = modelRegistry.model();
        require(
            MerkleProof.verify(modelMerkleProof, modelRoot, treeLeaf), "DisputeGame: tree not in committed model"
        );

        int256 actualDelta = int256(TreeTraversal.traverse(treeParams, inputX));

        if (actualDelta == claimedPartialSumDelta) {
            _resolve(disputeId, d, d.oracle, "oracle traversal verified correct");
        } else {
            _resolve(disputeId, d, d.challenger, "oracle traversal contradicted on-chain");
        }
    }

    function _resolve(uint256 disputeId, Dispute storage d, address winner, string memory reason) private {
        d.state = winner == d.challenger ? GameState.RESOLVED_CHALLENGER_WINS : GameState.RESOLVED_ORACLE_WINS;

        uint256 winnerBond = winner == d.challenger ? d.challengerBond : d.oracleBond;
        uint256 loserBond = winner == d.challenger ? d.oracleBond : d.challengerBond;

        // ponytail: loser's other half stays as protocol fee in this contract's balance;
        // add a treasury sweep function when there's an actual treasury to sweep to.
        payable(winner).transfer(winnerBond + loserBond / 2);

        emit DisputeResolved(disputeId, winner, reason);
    }
}
