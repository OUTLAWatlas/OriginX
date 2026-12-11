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
    }

    uint256 public constant MIN_STAKE = 0.01 ether;
    uint256 public constant SEED_DELAY_BLOCKS = 2;
    /// @notice How long after registration closes a stake stays locked.
    uint256 public constant STAKE_LOCK = 7 days;

    address public immutable operator;

    mapping(uint256 => RoundState) public roundState;
    mapping(uint256 => uint256) public seedRevealBlock;
    mapping(uint256 => bytes32) public seed;
    mapping(uint256 => uint256) public closedAt;
    mapping(uint256 => mapping(address => ContributorInfo)) public contributors;
    mapping(uint256 => address[]) public contributorList;

    event RoundOpened(uint256 indexed roundId);
    event ContributorRegistered(uint256 indexed roundId, address indexed contributor, bytes32 datasetHash, string ipfsCID);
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
            registeredAtBlock: block.number
        });
        contributorList[roundId].push(msg.sender);

        emit ContributorRegistered(roundId, msg.sender, datasetHash, ipfsCID);
    }

    function closeRegistration(uint256 roundId) external {
        require(msg.sender == operator, "ContributorRegistry: not operator");
        require(roundState[roundId] == RoundState.OPEN, "ContributorRegistry: registration not open");
        require(contributorList[roundId].length > 0, "ContributorRegistry: no contributors");

        roundState[roundId] = RoundState.CLOSED;
        closedAt[roundId] = block.timestamp;
        seedRevealBlock[roundId] = block.number + SEED_DELAY_BLOCKS;

        emit RegistrationClosed(roundId, contributorList[roundId].length, seedRevealBlock[roundId]);
    }

    function revealSeed(uint256 roundId) external {
        require(roundState[roundId] == RoundState.CLOSED, "ContributorRegistry: registration still open");
        require(seed[roundId] == bytes32(0), "ContributorRegistry: seed already revealed");
        require(block.number > seedRevealBlock[roundId], "ContributorRegistry: seed block not mined yet");

        bytes32 s = blockhash(seedRevealBlock[roundId]);
        require(s != bytes32(0), "ContributorRegistry: seed block too old, blockhash expired");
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
