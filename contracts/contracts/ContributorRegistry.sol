// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice Contributor registration + staking, followed by public seed
/// generation for committed-seed TMC-Shapley (see oracle/shapley/tmc_shapley.py).
///
/// Scoped per round. The first version had one global registration window and
/// one registration per address for the lifetime of the deployment, so a
/// contributor could never register a second dataset and round two was
/// impossible without redeploying. It also had no way to express "this round
/// does not exist", which let the portal render unrelated on-chain state as
/// though it belonged to whatever round the user typed.
///
/// Registration is two steps: a contributor stakes, then the operator attests
/// the standalone quality score the admission gate turns on. The chain enforces
/// the bar and records the score, so an under-bar admission cannot be quiet; it
/// cannot recompute the score, which needs the dataset.
///
/// ponytail: seed comes from a future blockhash, not Chainlink VRF -- the
/// project doc's own Risk 1 sanctions this for local/testnet demos (a miner
/// can bias a blockhash-derived seed). Swap in VRFConsumerBaseV2 before any
/// real-stake deployment; get_permutation() doesn't care how S was produced,
/// only that it was committed before registration closed.
///
/// LOO pre-filter approval is enforced by the oracle, not here -- any
/// sufficiently staked address can register on-chain.
contract ContributorRegistry {
    enum RoundState {
        NONE,
        OPEN,
        CLOSED
    }

    struct ContributorInfo {
        bytes32 datasetHash;
        string ipfsCID;
        uint256 stakedAmount;
        uint256 registeredAtBlock;
        /// @notice Standalone AUC x 1e6, as attested by the operator.
        uint256 admissionScore;
        /// @notice The one-step evaluation trace that score was taken from.
        bytes32 admissionTraceRoot;
    }

    uint256 public constant MIN_STAKE = 0.01 ether;
    uint256 public constant SEED_DELAY_BLOCKS = 2;
    /// @notice How long after registration closes a stake stays locked.
    uint256 public constant STAKE_LOCK = 7 days;
    /// @notice The admission bar, as standalone AUC x 1e6. Mirrors the oracle's
    /// AUTO_CARRY_BAR of 8.0 on its 0-10 scale.
    uint256 public constant QUALITY_BAR = 800_000;

    address public immutable operator;

    mapping(uint256 => RoundState) public roundState;
    mapping(uint256 => uint256) public seedRevealBlock;
    mapping(uint256 => bytes32) public seed;
    mapping(uint256 => uint256) public closedAt;
    mapping(uint256 => mapping(address => ContributorInfo)) public contributors;
    mapping(uint256 => address[]) public contributorList;

    event RoundOpened(uint256 indexed roundId);
    event ContributorRegistered(uint256 indexed roundId, address indexed contributor, bytes32 datasetHash, string ipfsCID);
    event ContributorAdmitted(uint256 indexed roundId, address indexed contributor, uint256 score);
    event SeedRearmed(uint256 indexed roundId, uint256 seedRevealBlock);
    event RegistrationClosed(uint256 indexed roundId, uint256 nContributors, uint256 seedRevealBlock);
    event SeedRevealed(uint256 indexed roundId, bytes32 seed);
    event StakeWithdrawn(uint256 indexed roundId, address indexed contributor, uint256 amount);

    constructor(address _operator) {
        operator = _operator;
    }

    /// @notice Opens a round for registration. Rounds must be opened explicitly
    /// so that "no such round" is a state the chain can express.
    function openRound(uint256 roundId) external {
        require(msg.sender == operator, "ContributorRegistry: not operator");
        require(roundState[roundId] == RoundState.NONE, "ContributorRegistry: round already exists");

        roundState[roundId] = RoundState.OPEN;
        emit RoundOpened(roundId);
    }

    function registerContributor(uint256 roundId, bytes32 datasetHash, string calldata ipfsCID) external payable {
        require(roundState[roundId] == RoundState.OPEN, "ContributorRegistry: registration not open");
        require(msg.value >= MIN_STAKE, "ContributorRegistry: insufficient stake");
        require(contributors[roundId][msg.sender].registeredAtBlock == 0, "ContributorRegistry: already registered");

        contributors[roundId][msg.sender] = ContributorInfo({
            datasetHash: datasetHash,
            ipfsCID: ipfsCID,
            stakedAmount: msg.value,
            registeredAtBlock: block.number,
            admissionScore: 0,
            admissionTraceRoot: bytes32(0)
        });

        emit ContributorRegistered(roundId, msg.sender, datasetHash, ipfsCID);
    }

    /// @notice Admits a staked contributor at the quality score the operator
    /// attests, and only at or above the bar. Admission order is the contributor
    /// order everything downstream counts in: the evaluation trace's permutations
    /// and the payout split both index into this list.
    function admitContributor(uint256 roundId, address contributor, uint256 score, bytes32 admissionTraceRoot)
        external
    {
        require(msg.sender == operator, "ContributorRegistry: not operator");
        require(roundState[roundId] == RoundState.OPEN, "ContributorRegistry: registration not open");
        ContributorInfo storage info = contributors[roundId][contributor];
        require(info.registeredAtBlock != 0, "ContributorRegistry: not registered");
        require(info.admissionTraceRoot == bytes32(0), "ContributorRegistry: already admitted");
        require(score >= QUALITY_BAR, "ContributorRegistry: below the quality bar");
        require(admissionTraceRoot != bytes32(0), "ContributorRegistry: no admission trace");

        info.admissionScore = score;
        info.admissionTraceRoot = admissionTraceRoot;
        contributorList[roundId].push(contributor);

        emit ContributorAdmitted(roundId, contributor, score);
    }

    function isAdmitted(uint256 roundId, address contributor) external view returns (bool) {
        return contributors[roundId][contributor].admissionTraceRoot != bytes32(0);
    }

    function closeRegistration(uint256 roundId) external {
        require(msg.sender == operator, "ContributorRegistry: not operator");
        require(roundState[roundId] == RoundState.OPEN, "ContributorRegistry: registration not open");
        require(contributorList[roundId].length > 0, "ContributorRegistry: no admitted contributors");

        roundState[roundId] = RoundState.CLOSED;
        closedAt[roundId] = block.timestamp;
        seedRevealBlock[roundId] = block.number + SEED_DELAY_BLOCKS;

        emit RegistrationClosed(roundId, contributorList[roundId].length, seedRevealBlock[roundId]);
    }

    /// @notice Points the seed at a fresh future block after the old one aged
    /// out of `blockhash`, which otherwise leaves the round permanently unable
    /// to produce a seed.
    ///
    /// Callable by anyone, deliberately: an operator that wanted a seed it liked
    /// better could otherwise get one by simply never revealing in time, and the
    /// grind costs it nothing. Here it has to out-wait every other participant,
    /// 256 blocks at a time, in public.
    function rearmSeed(uint256 roundId) external {
        require(roundState[roundId] == RoundState.CLOSED, "ContributorRegistry: registration still open");
        require(seed[roundId] == bytes32(0), "ContributorRegistry: seed already revealed");
        require(block.number > seedRevealBlock[roundId], "ContributorRegistry: seed block not mined yet");
        require(blockhash(seedRevealBlock[roundId]) == bytes32(0), "ContributorRegistry: seed is still available");

        seedRevealBlock[roundId] = block.number + SEED_DELAY_BLOCKS;

        emit SeedRearmed(roundId, seedRevealBlock[roundId]);
    }

    function revealSeed(uint256 roundId) external {
        require(roundState[roundId] == RoundState.CLOSED, "ContributorRegistry: registration still open");
        require(seed[roundId] == bytes32(0), "ContributorRegistry: seed already revealed");
        require(block.number > seedRevealBlock[roundId], "ContributorRegistry: seed block not mined yet");

        bytes32 s = blockhash(seedRevealBlock[roundId]);
        require(s != bytes32(0), "ContributorRegistry: blockhash expired; call rearmSeed");
        seed[roundId] = s;

        emit SeedRevealed(roundId, s);
    }

    /// @notice Returns a contributor's stake once the lock has passed. The
    /// registration record stays: carry-forward still depends on it.
    function withdrawStake(uint256 roundId) external {
        require(roundState[roundId] == RoundState.CLOSED, "ContributorRegistry: registration still open");
        require(block.timestamp >= closedAt[roundId] + STAKE_LOCK, "ContributorRegistry: stake still locked");
        uint256 amount = contributors[roundId][msg.sender].stakedAmount;
        require(amount > 0, "ContributorRegistry: nothing to withdraw");

        contributors[roundId][msg.sender].stakedAmount = 0;
        (bool ok,) = msg.sender.call{value: amount}("");
        require(ok, "ContributorRegistry: transfer failed");

        emit StakeWithdrawn(roundId, msg.sender, amount);
    }

    function contributorCount(uint256 roundId) external view returns (uint256) {
        return contributorList[roundId].length;
    }

    function registrationOpen(uint256 roundId) external view returns (bool) {
        return roundState[roundId] == RoundState.OPEN;
    }

    function roundExists(uint256 roundId) external view returns (bool) {
        return roundState[roundId] != RoundState.NONE;
    }
}
