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
        uint256 roundId;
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
    /// @dev Provider disputes per (round, trace root) that are open or were lost
    /// by the oracle. A result cannot lock while this is non-zero.
    mapping(bytes32 => uint256) private blocking;

    uint256 public constant ROUND_DURATION = 2 days;
    uint256 public constant MIN_BOND = 0.01 ether;

    address public immutable treasury;
    /// @notice Slashed remainder held for the treasury, withdrawable by it.
    uint256 public treasuryBalance;

    event DisputeInitiated(uint256 indexed disputeId, address challenger, DisputeKind kind);
    event L1Bisected(uint256 indexed disputeId, uint256 lo, uint256 hi);
    event L1Converged(uint256 indexed disputeId, uint256 disputedStep);
    event L2Committed(uint256 indexed disputeId, bytes32 partialSumRoot);
    event L2Bisected(uint256 indexed disputeId, uint256 lo, uint256 hi);
    event L2Converged(uint256 indexed disputeId, uint256 isolatedTreeIdx);
    event DisputeResolved(uint256 indexed disputeId, address winner, string reason);
    event TreasuryWithdrawn(address indexed to, uint256 amount);

    constructor(address _modelRegistry, address _treasury) {
        modelRegistry = ModelRegistry(_modelRegistry);
        require(_treasury != address(0), "DisputeGame: treasury is the zero address");
        treasury = _treasury;
    }

    function initiateDispute(
        uint256 roundId,
        bytes32 evalTraceMerkleRoot,
        uint256 totalEvalSteps,
        DisputeKind kind
    ) external payable returns (uint256 disputeId) {
        require(msg.value >= MIN_BOND, "DisputeGame: insufficient challenger bond");
        require(totalEvalSteps > 0, "DisputeGame: empty trace");
        // Fail here rather than at commitL2, where an uncommitted model used to
        // collapse the level-two interval to [0, 0) and strand the dispute.
        require(modelRegistry.isCommitted(roundId), "DisputeGame: round has no committed model");

        disputeId = ++disputeCount;
        Dispute storage d = disputes[disputeId];
        d.challenger = msg.sender;
        d.roundId = roundId;
        d.evalTraceMerkleRoot = evalTraceMerkleRoot;
        d.l1Hi = totalEvalSteps;
        d.deadline = block.timestamp + ROUND_DURATION;
        d.challengerBond = msg.value;
        d.state = GameState.AWAITING_L1;
        d.kind = kind;
        if (kind == DisputeKind.PROVIDER) blocking[keccak256(abi.encode(roundId, evalTraceMerkleRoot))]++;

        emit DisputeInitiated(disputeId, msg.sender, kind);
    }

    /// @notice True while a provider dispute against this result is open, and
    /// forever once one has been won.
    function isBlocked(uint256 roundId, bytes32 evalTraceMerkleRoot) external view returns (bool) {
        return blocking[keccak256(abi.encode(roundId, evalTraceMerkleRoot))] > 0;
    }

    /// @notice Narrow, stable view for other contracts (e.g. ModelMarketplace) to
    /// check a dispute's outcome without depending on the full Dispute field layout.
    function disputeChallengerAndState(uint256 disputeId) external view returns (address challenger, GameState state) {
        Dispute storage d = disputes[disputeId];
        return (d.challenger, d.state);
    }

    /// @notice Everything a counterparty contract needs to bind a dispute to the
    /// thing it is supposed to be about. Without the root and the kind, a caller
    /// can only check *that* a dispute was won, not *what it was about*.
    function disputeSummary(uint256 disputeId)
        external
        view
        returns (
            address challenger,
            GameState state,
            bytes32 evalTraceMerkleRoot,
            DisputeKind kind,
            uint256 roundId
        )
    {
        Dispute storage d = disputes[disputeId];
        return (d.challenger, d.state, d.evalTraceMerkleRoot, d.kind, d.roundId);
    }

    /// @notice Which party the game is waiting on, and so who forfeits on timeout.
    /// The challenger drives both bisections; the oracle responds, commits the
    /// per-tree outputs, and produces the terminal proof.
    function awaitedParty(uint256 disputeId) public view returns (address) {
        Dispute storage d = disputes[disputeId];
        if (d.state == GameState.AWAITING_L1) return d.oracle == address(0) ? address(1) : d.oracle;
        if (d.state == GameState.L1_BISECTING) return d.challenger;
        if (d.state == GameState.AWAITING_L2_COMMIT) return d.oracle;
        if (d.state == GameState.L2_BISECTING) return d.challenger;
        if (d.state == GameState.AWAITING_TREE_PROOF) return d.oracle;
        return address(0); // already resolved
    }

    /// @notice Resolve a dispute whose awaited party let the clock run out.
    ///
    /// Without this the deadline only ever *blocks* progress: every step requires
    /// being inside it, but nothing acted on passing it, so an oracle certain to
    /// lose could simply stop responding and strand both bonds forever. Walking
    /// away is now the same as losing, which is what makes the bond mean anything.
    function resolveTimeout(uint256 disputeId) external {
        Dispute storage d = disputes[disputeId];
        require(d.challenger != address(0), "DisputeGame: no such dispute");
        require(
            d.state != GameState.RESOLVED_CHALLENGER_WINS && d.state != GameState.RESOLVED_ORACLE_WINS,
            "DisputeGame: already resolved"
        );
        require(block.timestamp > d.deadline, "DisputeGame: not timed out yet");

        if (d.state == GameState.AWAITING_L1) {
            // Nobody answered the challenge. The oracle never bonded, so there is
            // nothing to slash: the challenger simply takes their own bond back.
            d.state = GameState.RESOLVED_CHALLENGER_WINS;
            uint256 refund = d.challengerBond;
            d.challengerBond = 0;
            payable(d.challenger).transfer(refund);
            emit DisputeResolved(disputeId, d.challenger, "oracle never responded");
            return;
        }

        address awaited = awaitedParty(disputeId);
        address winner = awaited == d.challenger ? d.oracle : d.challenger;
        _resolve(disputeId, d, winner, "opponent abandoned the game");
    }

    /// @notice Sweep the slashed remainder. Callable by the treasury only.
    function withdrawTreasury(uint256 amount) external {
        require(msg.sender == treasury, "DisputeGame: not treasury");
        require(amount <= treasuryBalance, "DisputeGame: amount exceeds balance");
        treasuryBalance -= amount;
        payable(treasury).transfer(amount);
        emit TreasuryWithdrawn(treasury, amount);
    }

    /// @dev Operator only. If anyone could answer, a challenger could play both
    /// sides, lose on purpose from the "oracle" wallet, and collect the refund.
    function respondToDispute(uint256 disputeId) external payable {
        Dispute storage d = disputes[disputeId];
        require(d.state == GameState.AWAITING_L1, "DisputeGame: wrong state");
        require(msg.sender == modelRegistry.operator(), "DisputeGame: only the operator can respond");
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
        require(msg.sender == d.challenger, "DisputeGame: only challenger");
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

        (, uint256 nTrees) = modelRegistry.requireModel(d.roundId);
        require(nTrees > 1, "DisputeGame: a single-tree model cannot be bisected");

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
        require(msg.sender == d.challenger, "DisputeGame: only challenger");
        require(block.timestamp <= d.deadline, "DisputeGame: round timed out");
        require(midpoint > d.l2Lo && midpoint < d.l2Hi, "DisputeGame: midpoint out of range");

        (, uint256 nTrees) = modelRegistry.requireModel(d.roundId);
        _requireCommittedOutput(d.partialSumMerkleRoot, nTrees, midpoint, partialSumAtMid, merkleProof);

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
    /// the oracle committed for that tree in commitL2. This is the payoff of the
    /// whole bisection: one tree traversal instead of the full ensemble.
    ///
    /// Oracle only, and only with the committed value: a free-form claim would let
    /// the challenger submit garbage to win, or a lying oracle submit the truth.
    /// An oracle that cannot prove its commitment loses by timeout.
    function submitTreeProof(
        uint256 disputeId,
        bytes calldata treeParams,
        bytes32[] calldata modelMerkleProof,
        bytes calldata inputX,
        int256 claimedPartialSumDelta,
        bytes32[] calldata outputMerkleProof
    ) external {
        Dispute storage d = disputes[disputeId];
        require(d.state == GameState.AWAITING_TREE_PROOF, "DisputeGame: wrong state");
        require(msg.sender == d.oracle, "DisputeGame: only oracle");
        require(block.timestamp <= d.deadline, "DisputeGame: round timed out");
        require(keccak256(inputX) == d.inputXHash, "DisputeGame: input mismatch");

        bytes32 treeHash = keccak256(treeParams);
        bytes32 treeLeaf = keccak256(abi.encode(d.isolatedTreeIdx, treeHash));
        (bytes32 modelRoot, uint256 nTrees) = modelRegistry.requireModel(d.roundId);
        _requireCommittedOutput(
            d.partialSumMerkleRoot, nTrees, d.isolatedTreeIdx, claimedPartialSumDelta, outputMerkleProof
        );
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

    /// @dev Position-bound Merkle check: the depth is fixed by the tree count and
    /// left/right comes from the index bits, so each index has exactly one slot.
    /// OpenZeppelin's sorted-pair verify would let one root hold two different
    /// values for the same tree.
    function _requireCommittedOutput(
        bytes32 root,
        uint256 nTrees,
        uint256 index,
        int256 value,
        bytes32[] calldata proof
    ) private pure {
        uint256 depth = proof.length;
        require(
            depth > 0 && depth <= 8 && (1 << depth) >= nTrees && (1 << (depth - 1)) < nTrees,
            "DisputeGame: invalid partial sum proof"
        );

        bytes32 node = keccak256(abi.encode(index, value));
        for (uint256 i = 0; i < depth; i++) {
            node = (index >> i) & 1 == 0
                ? keccak256(abi.encodePacked(node, proof[i]))
                : keccak256(abi.encodePacked(proof[i], node));
        }
        require(node == root, "DisputeGame: invalid partial sum proof");
    }

    function _resolve(uint256 disputeId, Dispute storage d, address winner, string memory reason) private {
        d.state = winner == d.challenger ? GameState.RESOLVED_CHALLENGER_WINS : GameState.RESOLVED_ORACLE_WINS;

        uint256 winnerBond = winner == d.challenger ? d.challengerBond : d.oracleBond;
        uint256 loserBond = winner == d.challenger ? d.oracleBond : d.challengerBond;

        // Zero the bonds before paying out: _resolve is reachable from several
        // entry points and the balances must not be spendable twice.
        d.challengerBond = 0;
        d.oracleBond = 0;

        if (d.kind == DisputeKind.PROVIDER && winner != d.challenger) {
            blocking[keccak256(abi.encode(d.roundId, d.evalTraceMerkleRoot))]--;
        }

        // Half the loser's bond rewards the winner; the rest is booked to the
        // treasury rather than left stranded in this contract's balance.
        uint256 toWinner = winnerBond + loserBond / 2;
        treasuryBalance += loserBond - loserBond / 2;
        payable(winner).transfer(toWinner);

        emit DisputeResolved(disputeId, winner, reason);
    }
}
