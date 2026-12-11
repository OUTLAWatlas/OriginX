// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";
import "./TreeTraversal.sol";
import "./ModelRegistry.sol";
import "./Permutation.sol";

/// @dev The round facts DisputeGame needs from ContributorRegistry. An interface
/// rather than an import: all this game needs is the committed seed and how many
/// contributors it covers.
interface ISeedSource {
    function seed(uint256 roundId) external view returns (bytes32);
    function contributorCount(uint256 roundId) external view returns (uint256);
}

/// @notice Dispute game over one step of a TMC-Shapley evaluation trace. A step
/// claims "the model trained on this coalition scores X on the validation set",
/// and commits that model and its predictions alongside X. The chain checks the
/// claim in three links:
///   1. bisect the trace to one step (Level 1);
///   2. recompute the step's AUC from its committed predictions;
///   3. pick one prediction, bisect the model's running tree sum for it (Level 2),
///      and replay the single contested tree.
///
/// A step is also bound to the round's committed seed: its contributor must be
/// the one the seed's permutation puts at its position, and its position in the
/// trace must match. Otherwise the oracle could evaluate whatever permutations
/// flattered it and the committed seed would mean nothing.
///
/// A SHARES dispute uses the same Level 2 machinery against a different claim:
/// that one contributor's summed marginal contribution, which the payout split
/// is derived from, follows from the trace.
///
/// What this cannot check: that the committed model really is what training on
/// that coalition produces. That takes retraining, which is only possible
/// off-chain.
contract DisputeGame {
    enum GameState {
        AWAITING_L1,
        L1_BISECTING,
        AWAITING_STEP_REVEAL,
        AWAITING_POINT,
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
        BUYER,
        SHARES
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
        /// @dev For SHARES, the contributor index under dispute.
        uint256 subject;
        uint256 isolatedTreeIdx;
        bytes32 inputXHash;
        uint256 deadline;
        uint256 challengerBond;
        uint256 oracleBond;
        GameState state;
        DisputeKind kind;
        uint256 totalSteps;
        // From the isolated step, once the oracle reveals it.
        bytes32 modelRoot;
        /// @dev Whatever Level 2 bisects: the model's trees, or for SHARES the
        /// number of permutations K.
        uint256 nTrees;
        bytes32 predictionsHash;
        // The prediction the challenger picked.
        int256 claimedPrediction;
    }

    /// @notice One evaluation step, exactly as hashed into the trace.
    struct Step {
        uint256 permutation;
        uint256 position;
        uint256 contributor;
        uint256 score; // AUC x 1e6, floored
        bytes32 modelRoot;
        uint256 nTrees;
        bytes32 predictionsHash; // keccak256(abi.encode(int256[])), one per validation point
    }

    ModelRegistry public immutable modelRegistry;
    ISeedSource public immutable seedSource;
    uint256 public disputeCount;
    mapping(uint256 => Dispute) public disputes;
    /// @dev Provider disputes per (round, trace root) that are open or were lost
    /// by the oracle. A result cannot lock while this is non-zero.
    mapping(bytes32 => uint256) private blocking;

    uint256 public constant ROUND_DURATION = 2 days;
    uint256 public constant MIN_BOND = 0.01 ether;
    uint256 public constant SCORE_SCALE = 1_000_000;
    /// @notice Scoring is quadratic in the validation set size, so it is capped.
    uint256 public constant MAX_POINTS = 256;
    /// @notice V(empty coalition) x SCORE_SCALE: a model with no data is a coin
    /// flip. Must match tmc_shapley's empty_value.
    int256 public constant EMPTY_SCORE = 500_000;

    address public immutable treasury;
    /// @notice Slashed remainder held for the treasury, withdrawable by it.
    uint256 public treasuryBalance;

    event DisputeInitiated(uint256 indexed disputeId, address challenger, DisputeKind kind);
    event L1Bisected(uint256 indexed disputeId, uint256 lo, uint256 hi);
    event L1Converged(uint256 indexed disputeId, uint256 disputedStep);
    event StepRevealed(uint256 indexed disputeId, uint256 score);
    event PointChallenged(uint256 indexed disputeId, uint256 point);
    event L2Committed(uint256 indexed disputeId, bytes32 partialSumRoot);
    event L2Bisected(uint256 indexed disputeId, uint256 lo, uint256 hi);
    event L2Converged(uint256 indexed disputeId, uint256 isolatedTreeIdx);
    event MarginalProven(uint256 indexed disputeId, uint256 permutation, int256 marginal);
    event DisputeResolved(uint256 indexed disputeId, address winner, string reason);
    event TreasuryWithdrawn(address indexed to, uint256 amount);

    constructor(address _modelRegistry, address _seedSource, address _treasury) {
        modelRegistry = ModelRegistry(_modelRegistry);
        seedSource = ISeedSource(_seedSource);
        require(_treasury != address(0), "DisputeGame: treasury is the zero address");
        treasury = _treasury;
    }

    function initiateDispute(
        uint256 roundId,
        bytes32 evalTraceMerkleRoot,
        uint256 totalEvalSteps,
        DisputeKind kind,
        uint256 subject
    ) external payable returns (uint256 disputeId) {
        require(msg.value >= MIN_BOND, "DisputeGame: insufficient challenger bond");
        require(totalEvalSteps > 0, "DisputeGame: empty trace");
        // Fail here rather than at the reveal, which would hand the challenger
        // the game for something the oracle could not have answered.
        require(modelRegistry.validationHash(roundId) != bytes32(0), "DisputeGame: round has no validation set");
        require(seedSource.seed(roundId) != bytes32(0), "DisputeGame: round has no revealed seed");

        uint256 n = seedSource.contributorCount(roundId);
        require(n > 0 && totalEvalSteps % n == 0, "DisputeGame: trace length is not a multiple of n");
        if (kind == DisputeKind.SHARES) {
            require(subject < n, "DisputeGame: no such contributor");
            require(modelRegistry.totalsCount(roundId) == n, "DisputeGame: round has no committed marginal totals");
        }

        disputeId = ++disputeCount;
        Dispute storage d = disputes[disputeId];
        d.challenger = msg.sender;
        d.roundId = roundId;
        d.evalTraceMerkleRoot = evalTraceMerkleRoot;
        d.l1Hi = totalEvalSteps;
        d.totalSteps = totalEvalSteps;
        d.deadline = block.timestamp + ROUND_DURATION;
        d.challengerBond = msg.value;
        d.state = GameState.AWAITING_L1;
        d.kind = kind;
        d.subject = subject;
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
        if (d.state == GameState.AWAITING_STEP_REVEAL) return d.oracle;
        if (d.state == GameState.AWAITING_POINT) return d.challenger;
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
        d.deadline = block.timestamp + ROUND_DURATION;

        if (d.kind == DisputeKind.SHARES) {
            // Nothing to bisect at Level 1: the claim is about one contributor
            // across every permutation, so Level 2 bisects the permutations.
            d.nTrees = d.totalSteps / seedSource.contributorCount(d.roundId);
            d.state = GameState.AWAITING_L2_COMMIT;
        } else if (d.totalSteps == 1) {
            d.state = GameState.AWAITING_STEP_REVEAL; // already isolated
            emit L1Converged(disputeId, 0);
        } else {
            d.state = GameState.L1_BISECTING;
        }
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
        require(
            _verifyAt(d.evalTraceMerkleRoot, d.totalSteps, midpoint, leaf, merkleProof),
            "DisputeGame: invalid trace proof"
        );

        if (challengerDisputesLeft) {
            d.l1Hi = midpoint;
        } else {
            d.l1Lo = midpoint;
        }
        d.deadline = block.timestamp + ROUND_DURATION;

        if (d.l1Hi - d.l1Lo == 1) {
            d.state = GameState.AWAITING_STEP_REVEAL;
            emit L1Converged(disputeId, d.l1Lo);
        } else {
            emit L1Bisected(disputeId, d.l1Lo, d.l1Hi);
        }
    }

    /// @notice The oracle opens the isolated step, and the chain recomputes its
    /// score from its predictions. A score that does not follow loses here.
    function revealStep(
        uint256 disputeId,
        Step calldata step,
        int256[] calldata predictions,
        bytes32[] calldata inputHashes,
        bytes calldata labels,
        bytes32[] calldata traceProof
    ) external {
        Dispute storage d = disputes[disputeId];
        require(d.state == GameState.AWAITING_STEP_REVEAL, "DisputeGame: wrong state");
        require(msg.sender == d.oracle, "DisputeGame: only oracle");
        require(block.timestamp <= d.deadline, "DisputeGame: round timed out");

        _requireStepBelongsHere(d, step, d.l1Lo, traceProof);
        require(keccak256(abi.encode(predictions)) == step.predictionsHash, "DisputeGame: wrong predictions");
        require(
            keccak256(abi.encode(inputHashes, labels)) == modelRegistry.validationHash(d.roundId),
            "DisputeGame: wrong validation set"
        );
        require(
            predictions.length == labels.length && inputHashes.length == labels.length && labels.length <= MAX_POINTS,
            "DisputeGame: bad validation set size"
        );
        require(step.nTrees > 0 && step.nTrees <= modelRegistry.MAX_TREES(), "DisputeGame: nTrees out of bounds");

        emit StepRevealed(disputeId, step.score);

        if (_auc(predictions, labels) != step.score) {
            _resolve(disputeId, d, d.challenger, "score does not follow from the predictions");
            return;
        }

        d.modelRoot = step.modelRoot;
        d.nTrees = step.nTrees;
        d.predictionsHash = step.predictionsHash;
        d.state = GameState.AWAITING_POINT;
        d.deadline = block.timestamp + ROUND_DURATION;
    }

    /// @notice The challenger names the prediction it believes the model does not
    /// produce.
    function challengePoint(
        uint256 disputeId,
        uint256 point,
        int256[] calldata predictions,
        bytes32[] calldata inputHashes,
        bytes calldata labels
    ) external {
        Dispute storage d = disputes[disputeId];
        require(d.state == GameState.AWAITING_POINT, "DisputeGame: wrong state");
        require(msg.sender == d.challenger, "DisputeGame: only challenger");
        require(block.timestamp <= d.deadline, "DisputeGame: round timed out");
        require(keccak256(abi.encode(predictions)) == d.predictionsHash, "DisputeGame: wrong predictions");
        require(
            keccak256(abi.encode(inputHashes, labels)) == modelRegistry.validationHash(d.roundId),
            "DisputeGame: wrong validation set"
        );

        d.claimedPrediction = predictions[point];
        d.inputXHash = inputHashes[point];
        d.state = GameState.AWAITING_L2_COMMIT;
        d.deadline = block.timestamp + ROUND_DURATION;

        emit PointChallenged(disputeId, point);
    }

    /// @notice The oracle commits a running sum that must end where it has
    /// already committed itself: the prediction it claimed, or for SHARES the
    /// contributor's total the payout split was derived from. Either way a false
    /// endpoint forces at least one false step in between.
    function commitL2(uint256 disputeId, bytes32 partialSumMerkleRoot, bytes32[] calldata finalSumProof) external {
        Dispute storage d = disputes[disputeId];
        require(d.state == GameState.AWAITING_L2_COMMIT, "DisputeGame: wrong state");
        require(msg.sender == d.oracle, "DisputeGame: only oracle");
        require(block.timestamp <= d.deadline, "DisputeGame: round timed out");
        int256 endpoint =
            d.kind == DisputeKind.SHARES ? modelRegistry.total(d.roundId, d.subject) : d.claimedPrediction;
        _requireSum(partialSumMerkleRoot, d.nTrees, d.nTrees - 1, endpoint, finalSumProof);

        d.partialSumMerkleRoot = partialSumMerkleRoot;
        d.l2Hi = d.nTrees;
        d.state = d.nTrees == 1 ? GameState.AWAITING_TREE_PROOF : GameState.L2_BISECTING;
        d.deadline = block.timestamp + ROUND_DURATION;

        emit L2Committed(disputeId, partialSumMerkleRoot);
    }

    /// @dev The challenger proves the committed sum just before `midpoint`. If it
    /// is already wrong the error is on the left, otherwise on the right.
    function bisectL2(
        uint256 disputeId,
        uint256 midpoint,
        int256 partialSumBeforeMid,
        bytes32[] calldata merkleProof,
        bool challengerDisputesLeft
    ) external {
        Dispute storage d = disputes[disputeId];
        require(d.state == GameState.L2_BISECTING, "DisputeGame: wrong state");
        require(msg.sender == d.challenger, "DisputeGame: only challenger");
        require(block.timestamp <= d.deadline, "DisputeGame: round timed out");
        require(midpoint > d.l2Lo && midpoint < d.l2Hi, "DisputeGame: midpoint out of range");

        _requireSum(d.partialSumMerkleRoot, d.nTrees, midpoint - 1, partialSumBeforeMid, merkleProof);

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

    /// @dev Terminal step: replay exactly one tree on-chain and compare it with
    /// the jump in the oracle's committed running sum across that tree.
    ///
    /// Oracle only, and only with committed sums: free-form claims would let the
    /// challenger submit garbage to win, or a lying oracle submit the truth. An
    /// oracle that cannot prove its commitment loses by timeout.
    function submitTreeProof(
        uint256 disputeId,
        bytes calldata treeParams,
        bytes32[] calldata modelMerkleProof,
        bytes calldata inputX,
        int256 sumBefore,
        bytes32[] calldata sumBeforeProof,
        int256 sumAfter,
        bytes32[] calldata sumAfterProof
    ) external {
        Dispute storage d = disputes[disputeId];
        require(d.state == GameState.AWAITING_TREE_PROOF, "DisputeGame: wrong state");
        require(d.kind != DisputeKind.SHARES, "DisputeGame: shares disputes end in proveMarginal");
        require(msg.sender == d.oracle, "DisputeGame: only oracle");
        require(block.timestamp <= d.deadline, "DisputeGame: round timed out");
        require(keccak256(inputX) == d.inputXHash, "DisputeGame: input mismatch");

        uint256 tree = d.isolatedTreeIdx;
        // Nothing precedes the first tree, so its running sum starts at zero.
        if (tree == 0) {
            require(sumBefore == 0, "DisputeGame: invalid partial sum proof");
        } else {
            _requireSum(d.partialSumMerkleRoot, d.nTrees, tree - 1, sumBefore, sumBeforeProof);
        }
        _requireSum(d.partialSumMerkleRoot, d.nTrees, tree, sumAfter, sumAfterProof);

        bytes32 treeLeaf = keccak256(abi.encode(tree, keccak256(treeParams)));
        require(
            MerkleProof.verify(modelMerkleProof, d.modelRoot, treeLeaf), "DisputeGame: tree not in committed model"
        );

        if (int256(TreeTraversal.traverse(treeParams, inputX)) == sumAfter - sumBefore) {
            _resolve(disputeId, d, d.oracle, "oracle traversal verified correct");
        } else {
            _resolve(disputeId, d, d.challenger, "oracle traversal contradicted on-chain");
        }
    }

    /// @notice Terminal step of a SHARES dispute: the contributor's marginal in
    /// the one isolated permutation, checked against the two trace steps it is
    /// the difference of.
    ///
    /// The steps' own scores are not recomputed here. A false score in the trace
    /// is a PROVIDER dispute; this one only asks whether the total the payout was
    /// derived from follows from the trace as committed.
    function proveMarginal(
        uint256 disputeId,
        Step calldata stepAt,
        bytes32[] calldata stepAtProof,
        Step calldata stepBefore,
        bytes32[] calldata stepBeforeProof,
        int256 sumBefore,
        bytes32[] calldata sumBeforeProof,
        int256 sumAt,
        bytes32[] calldata sumAtProof
    ) external {
        Dispute storage d = disputes[disputeId];
        require(d.state == GameState.AWAITING_TREE_PROOF, "DisputeGame: wrong state");
        require(d.kind == DisputeKind.SHARES, "DisputeGame: not a shares dispute");
        require(msg.sender == d.oracle, "DisputeGame: only oracle");
        require(block.timestamp <= d.deadline, "DisputeGame: round timed out");

        uint256 k = d.isolatedTreeIdx; // the isolated permutation
        uint256 n = seedSource.contributorCount(d.roundId);
        uint256 position = Permutation.positionOf(seedSource.seed(d.roundId), k, n, d.subject);

        _requireStepBelongsHere(d, stepAt, k * n + position, stepAtProof);
        // Nothing precedes the first position, where the coalition is empty.
        int256 scoreBefore = EMPTY_SCORE;
        if (position > 0) {
            _requireStepBelongsHere(d, stepBefore, k * n + position - 1, stepBeforeProof);
            scoreBefore = int256(stepBefore.score);
        }

        if (k == 0) {
            require(sumBefore == 0, "DisputeGame: invalid partial sum proof");
        } else {
            _requireSum(d.partialSumMerkleRoot, d.nTrees, k - 1, sumBefore, sumBeforeProof);
        }
        _requireSum(d.partialSumMerkleRoot, d.nTrees, k, sumAt, sumAtProof);

        int256 marginal = int256(stepAt.score) - scoreBefore;
        emit MarginalProven(disputeId, k, marginal);

        if (sumAt - sumBefore == marginal) {
            _resolve(disputeId, d, d.oracle, "marginal matches the committed trace");
        } else {
            _resolve(disputeId, d, d.challenger, "marginal contradicted by the committed trace");
        }
    }

    /// @dev A step is this round's step at `index` only if the trace commits it
    /// there AND the committed seed puts that contributor at that position. The
    /// first check alone would let the oracle evaluate permutations of its own
    /// choosing and still answer every dispute, which is what the committed seed
    /// exists to prevent.
    function _requireStepBelongsHere(
        Dispute storage d,
        Step calldata step,
        uint256 index,
        bytes32[] calldata proof
    ) private view {
        bytes32 leaf = keccak256(abi.encode(index, keccak256(abi.encode(step))));
        require(
            _verifyAt(d.evalTraceMerkleRoot, d.totalSteps, index, leaf, proof), "DisputeGame: invalid trace proof"
        );

        uint256 n = seedSource.contributorCount(d.roundId);
        require(index == step.permutation * n + step.position, "DisputeGame: step is not at that trace index");
        require(
            step.contributor == Permutation.at(seedSource.seed(d.roundId), step.permutation, n, step.position),
            "DisputeGame: contributor does not match the committed seed"
        );
    }

    /// @dev AUC x SCORE_SCALE, floored; ties count half. Must match
    /// oracle/shapley/verifiable.py exactly.
    function _auc(int256[] calldata predictions, bytes calldata labels) private pure returns (uint256) {
        uint256 n = labels.length;
        int256[] memory positives = new int256[](n);
        int256[] memory negatives = new int256[](n);
        uint256 p;
        uint256 q;
        for (uint256 i = 0; i < n; i++) {
            if (labels[i] == bytes1(uint8(1))) positives[p++] = predictions[i];
            else negatives[q++] = predictions[i];
        }
        require(p > 0 && q > 0, "DisputeGame: validation set needs both classes");

        uint256 halfWins;
        for (uint256 i = 0; i < p; i++) {
            int256 x = positives[i];
            for (uint256 j = 0; j < q; j++) {
                if (x > negatives[j]) halfWins += 2;
                else if (x == negatives[j]) halfWins += 1;
            }
        }
        return (halfWins * SCORE_SCALE) / (2 * p * q);
    }

    function _requireSum(bytes32 root, uint256 nTrees, uint256 index, int256 value, bytes32[] calldata proof)
        private
        pure
    {
        require(
            _verifyAt(root, nTrees, index, keccak256(abi.encode(index, value)), proof),
            "DisputeGame: invalid partial sum proof"
        );
    }

    /// @dev Position-bound Merkle check: the depth is fixed by the leaf count and
    /// left/right comes from the index bits, so each index has exactly one slot.
    /// OpenZeppelin's sorted-pair verify would let one root hold two different
    /// values for the same index, and the oracle could reveal whichever suits it.
    function _verifyAt(bytes32 root, uint256 size, uint256 index, bytes32 leaf, bytes32[] calldata proof)
        private
        pure
        returns (bool)
    {
        uint256 depth = proof.length;
        if (index >= size || depth > 64 || (1 << depth) < size) return false;
        if (depth > 0 && (1 << (depth - 1)) >= size) return false;

        bytes32 node = leaf;
        for (uint256 i = 0; i < depth; i++) {
            node = (index >> i) & 1 == 0
                ? keccak256(abi.encodePacked(node, proof[i]))
                : keccak256(abi.encodePacked(proof[i], node));
        }
        return node == root;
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
