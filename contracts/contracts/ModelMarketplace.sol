// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "./DisputeGame.sol";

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

    constructor(address _paymentToken, address _disputeGame, address _operator) {
        paymentToken = IERC20(_paymentToken);
        disputeGame = DisputeGame(_disputeGame);
        operator = _operator;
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
    function postShares(
        uint256 roundId,
        address[] calldata contributors,
        uint256[] calldata bps,
        bytes32 evalTraceRoot
    ) external {
        require(msg.sender == operator, "ModelMarketplace: not operator");
        require(!roundLocked[roundId], "ModelMarketplace: already locked");
        require(contributors.length == bps.length && contributors.length > 0, "ModelMarketplace: length mismatch");
        require(evalTraceRoot != bytes32(0), "ModelMarketplace: missing evaluation trace root");
        require(proposedRoot[roundId] == evalTraceRoot, "ModelMarketplace: result was not proposed");
        require(
            block.timestamp >= proposedAt[roundId] + CHALLENGE_WINDOW, "ModelMarketplace: challenge window still open"
        );
        require(!disputeGame.isBlocked(roundId, evalTraceRoot), "ModelMarketplace: result is disputed");

        uint256 total;
        for (uint256 i = 0; i < contributors.length; i++) {
            require(shareBps[roundId][contributors[i]] == 0, "ModelMarketplace: duplicate contributor");
            require(bps[i] > 0, "ModelMarketplace: zero share");
            shareBps[roundId][contributors[i]] = bps[i];
            total += bps[i];
        }
        require(total == TOTAL_BPS, "ModelMarketplace: shares must sum to 10000 bps");

        roundContributors[roundId] = contributors;
        roundEvalTraceRoot[roundId] = evalTraceRoot;
        roundLocked[roundId] = true;

        emit SharesPosted(roundId, contributors.length);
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
        address[] storage contributors = roundContributors[p.roundId];
        for (uint256 i = 0; i < contributors.length; i++) {
            address c = contributors[i];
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
