// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "./DisputeGame.sol";
import "./ModelRegistry.sol";

/// @dev The ordered contributor list a round's split is apportioned over.
interface IContributorList {
    function contributorCount(uint256 roundId) external view returns (uint256);
    function contributorList(uint256 roundId, uint256 index) external view returns (address);
}

/// @notice Buyer-funded per-round reward ledger. Replaces a one-shot fixed pool
/// with an open-ended accrual model: a round's Shapley split (shareBps) locks once,
/// then any number of buyers can purchase access at any point afterward, each
/// purchase splitting into contributor balances by the already-locked split.
/// See PROTOCOL.md ss4-5, s7 for the buyer-dispute / refund path this implements.
contract ModelMarketplace {
    enum PurchaseState {
        HELD,
        DISPUTED,
        RELEASED,
        REFUNDED
    }

    struct Purchase {
        uint256 roundId;
        address buyer;
        uint256 amount;
        uint256 releaseAt;
        uint256 disputeId;
        PurchaseState state;
    }

    IERC20 public immutable paymentToken;
    DisputeGame public immutable disputeGame;
    ModelRegistry public immutable modelRegistry;
    IContributorList public immutable contributors;
    address public immutable operator;

    uint256 public constant PURCHASE_HOLD = 2 days;
    uint256 public constant TOTAL_BPS = 10_000;
    /// @notice How long a published result can be disputed before it may lock.
    uint256 public constant CHALLENGE_WINDOW = 2 days;

    mapping(uint256 => bytes32) public proposedRoot;
    mapping(uint256 => uint256) public proposedAt;

    mapping(uint256 => bool) public roundLocked;
    /// @notice The evaluation trace each round's split was computed from. This is
    /// what ties a dispute to a round: without it, a purchase could be refunded
    /// by winning a dispute about some entirely different round.
    mapping(uint256 => bytes32) public roundEvalTraceRoot;
    mapping(uint256 => mapping(address => uint256)) public shareBps;
    mapping(uint256 => address[]) public roundContributors;

    mapping(uint256 => Purchase) public purchases;
    uint256 public purchaseCount;

    mapping(address => uint256) public claimable;

    event ResultProposed(uint256 indexed roundId, bytes32 evalTraceRoot, uint256 lockableAt);
    event SharesPosted(uint256 indexed roundId, uint256 nContributors);
    event AccessPurchased(uint256 indexed purchaseId, uint256 indexed roundId, address indexed buyer, uint256 amount);
    event PurchaseDisputed(uint256 indexed purchaseId, uint256 indexed disputeId);
    event PurchaseReleased(uint256 indexed purchaseId);
    event PurchaseRefunded(uint256 indexed purchaseId);
    event Claimed(address indexed contributor, uint256 amount);

    constructor(
        address _paymentToken,
        address _disputeGame,
        address _modelRegistry,
        address _contributors,
        address _operator
    ) {
        paymentToken = IERC20(_paymentToken);
        disputeGame = DisputeGame(_disputeGame);
        modelRegistry = ModelRegistry(_modelRegistry);
        contributors = IContributorList(_contributors);
        operator = _operator;
    }

    /// @notice The split this round would lock: derived here from the marginal
    /// totals committed on ModelRegistry and the registration order, never
    /// supplied by the operator.
    ///
    /// Largest-remainder (Hamilton) apportionment, so the shares sum to exactly
    /// TOTAL_BPS. Must match oracle/shapley/shares.py. A negative total is
    /// clipped to zero: data that made the model worse is owed nothing, but must
    /// not claw value from the others.
    function derivedShares(uint256 roundId) public view returns (address[] memory who, uint256[] memory bps) {
        int256[] memory totals = modelRegistry.totals(roundId);
        uint256 n = totals.length;
        require(n > 0, "ModelMarketplace: round has no committed totals");
        require(contributors.contributorCount(roundId) == n, "ModelMarketplace: totals do not cover the round");

        uint256[] memory weight = new uint256[](n);
        uint256 sum;
        for (uint256 i = 0; i < n; i++) {
            if (totals[i] > 0) weight[i] = uint256(totals[i]);
            sum += weight[i];
        }
        require(sum > 0, "ModelMarketplace: no contributor has a positive total");

        uint256[] memory all = new uint256[](n);
        uint256[] memory remainder = new uint256[](n);
        uint256 assigned;
        for (uint256 i = 0; i < n; i++) {
            uint256 scaled = weight[i] * TOTAL_BPS;
            all[i] = scaled / sum;
            remainder[i] = scaled % sum;
            assigned += all[i];
        }
        // ponytail: O(n * leftover) scan for the biggest remainders, and leftover
        // is below n. Sort if a round ever has thousands of contributors.
        for (uint256 given = TOTAL_BPS - assigned; given > 0; given--) {
            uint256 best;
            for (uint256 i = 1; i < n; i++) {
                if (remainder[i] > remainder[best]) best = i;
            }
            all[best]++;
            remainder[best] = 0;
        }

        // A contributor owed nothing has no reason to be in the payout loop of
        // every future purchase. Dropping them loses no bps, since they have none.
        uint256 kept;
        for (uint256 i = 0; i < n; i++) {
            if (all[i] > 0) kept++;
        }
        who = new address[](kept);
        bps = new uint256[](kept);
        uint256 j;
        for (uint256 i = 0; i < n; i++) {
            if (all[i] == 0) continue;
            who[j] = contributors.contributorList(roundId, i);
            bps[j] = all[i];
            j++;
        }
    }

    /// @notice Publishes a round's evaluation trace and starts its challenge
    /// window. Proposing again (after recomputing) restarts the window.
    function proposeResult(uint256 roundId, bytes32 evalTraceRoot) external {
        require(msg.sender == operator, "ModelMarketplace: not operator");
        require(!roundLocked[roundId], "ModelMarketplace: already locked");
        require(evalTraceRoot != bytes32(0), "ModelMarketplace: missing evaluation trace root");

        proposedRoot[roundId] = evalTraceRoot;
        proposedAt[roundId] = block.timestamp;

        emit ResultProposed(roundId, evalTraceRoot, block.timestamp + CHALLENGE_WINDOW);
    }

    /// @dev Operator posts the oracle-computed, already-dispute-resolved split once
    /// per round -- same trust model as MerkleDistributor.postDistribution today.
    /// Permanently locked after this; see PROTOCOL.md s4.
    function postShares(uint256 roundId, bytes32 evalTraceRoot) external {
        require(msg.sender == operator, "ModelMarketplace: not operator");
        require(!roundLocked[roundId], "ModelMarketplace: already locked");
        require(evalTraceRoot != bytes32(0), "ModelMarketplace: missing evaluation trace root");
        require(proposedRoot[roundId] == evalTraceRoot, "ModelMarketplace: result was not proposed");
        require(
            block.timestamp >= proposedAt[roundId] + CHALLENGE_WINDOW, "ModelMarketplace: challenge window still open"
        );
        require(!disputeGame.isBlocked(roundId, evalTraceRoot), "ModelMarketplace: result is disputed");

        (address[] memory who, uint256[] memory bps) = derivedShares(roundId);
        for (uint256 i = 0; i < who.length; i++) {
            require(shareBps[roundId][who[i]] == 0, "ModelMarketplace: duplicate contributor");
            shareBps[roundId][who[i]] = bps[i];
        }

        roundContributors[roundId] = who;
        roundEvalTraceRoot[roundId] = evalTraceRoot;
        roundLocked[roundId] = true;

        emit SharesPosted(roundId, who.length);
    }

    function purchaseAccess(uint256 roundId, uint256 amount) external returns (uint256 purchaseId) {
        require(roundLocked[roundId], "ModelMarketplace: round not locked yet");
        require(amount > 0, "ModelMarketplace: zero amount");
        require(paymentToken.transferFrom(msg.sender, address(this), amount), "ModelMarketplace: payment failed");

        purchaseId = ++purchaseCount;
        purchases[purchaseId] = Purchase({
            roundId: roundId,
            buyer: msg.sender,
            amount: amount,
            releaseAt: block.timestamp + PURCHASE_HOLD,
            disputeId: 0,
            state: PurchaseState.HELD
        });

        emit AccessPurchased(purchaseId, roundId, msg.sender, amount);
    }

    /// @dev The buyer links an already-initiated DisputeGame challenge (kind BUYER)
    /// to this specific purchase, blocking its release until that dispute resolves.
    function flagPurchaseDispute(uint256 purchaseId, uint256 disputeId) external {
        Purchase storage p = purchases[purchaseId];
        require(p.state == PurchaseState.HELD, "ModelMarketplace: not held");
        require(msg.sender == p.buyer, "ModelMarketplace: not buyer");
        require(block.timestamp < p.releaseAt, "ModelMarketplace: hold already expired");

        (address challenger,, bytes32 root, DisputeGame.DisputeKind kind, uint256 disputedRound) =
            disputeGame.disputeSummary(disputeId);
        require(disputedRound == p.roundId, "ModelMarketplace: dispute is about a different round");
        require(challenger == msg.sender, "ModelMarketplace: not the challenger on that dispute");
        // Without these two checks a buyer could purchase one round, win a
        // dispute about a different round, and have this purchase refunded while
        // keeping the access: free access to anything, paid for by the oracle.
        require(root == roundEvalTraceRoot[p.roundId], "ModelMarketplace: dispute is about a different round");
        require(kind == DisputeGame.DisputeKind.BUYER, "ModelMarketplace: not a buyer dispute");

        p.disputeId = disputeId;
        p.state = PurchaseState.DISPUTED;

        emit PurchaseDisputed(purchaseId, disputeId);
    }

    /// @dev After the hold expires undisputed, or a linked dispute resolves,
    /// anyone can settle the purchase: release into the ledger, or refund the
    /// buyer if they won their dispute.
    function settlePurchase(uint256 purchaseId) external {
        Purchase storage p = purchases[purchaseId];

        if (p.state == PurchaseState.HELD) {
            require(block.timestamp >= p.releaseAt, "ModelMarketplace: still on hold");
            _release(purchaseId, p);
        } else if (p.state == PurchaseState.DISPUTED) {
            (, DisputeGame.GameState state) = disputeGame.disputeChallengerAndState(p.disputeId);
            if (state == DisputeGame.GameState.RESOLVED_CHALLENGER_WINS) {
                _refund(purchaseId, p);
            } else if (state == DisputeGame.GameState.RESOLVED_ORACLE_WINS) {
                _release(purchaseId, p);
            } else {
                revert("ModelMarketplace: dispute not resolved yet");
            }
        } else {
            revert("ModelMarketplace: already settled");
        }
    }

    function claim() external {
        uint256 amount = claimable[msg.sender];
        require(amount > 0, "ModelMarketplace: nothing to claim");
        claimable[msg.sender] = 0;
        require(paymentToken.transfer(msg.sender, amount), "ModelMarketplace: transfer failed");
        emit Claimed(msg.sender, amount);
    }

    function _release(uint256 purchaseId, Purchase storage p) private {
        p.state = PurchaseState.RELEASED;
        address[] storage paid = roundContributors[p.roundId];
        for (uint256 i = 0; i < paid.length; i++) {
            address c = paid[i];
            claimable[c] += (p.amount * shareBps[p.roundId][c]) / TOTAL_BPS;
        }
        emit PurchaseReleased(purchaseId);
    }

    function _refund(uint256 purchaseId, Purchase storage p) private {
        p.state = PurchaseState.REFUNDED;
        require(paymentToken.transfer(p.buyer, p.amount), "ModelMarketplace: refund failed");
        emit PurchaseRefunded(purchaseId);
    }
}
