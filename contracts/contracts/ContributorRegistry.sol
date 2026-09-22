// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice Contributor registration + staking, followed by public seed
/// generation for committed-seed TMC-Shapley (see oracle/shapley/tmc_shapley.py).
///
/// ponytail: seed comes from a future blockhash, not Chainlink VRF -- the
/// project doc's own Risk 1 sanctions this for local/testnet demos (a miner
/// can bias a blockhash-derived seed). Swap in VRFConsumerBaseV2 before any
/// real-stake deployment; get_permutation() doesn't care how S was produced,
/// only that it was committed before registration closed.
///
/// LOO pre-filter approval is not enforced yet (that's M7) -- any sufficiently
/// staked address can register.
contract ContributorRegistry {
    struct ContributorInfo {
        bytes32 datasetHash;
        string ipfsCID;
        uint256 stakedAmount;
        uint256 registeredAtBlock;
    }

    uint256 public constant MIN_STAKE = 0.01 ether;
    uint256 public constant SEED_DELAY_BLOCKS = 2;

    address public immutable operator;
    bool public registrationOpen = true;
    uint256 public seedRevealBlock;
    bytes32 public seed;

    mapping(address => ContributorInfo) public contributors;
    address[] public contributorList;

    event ContributorRegistered(address indexed contributor, bytes32 datasetHash, string ipfsCID);
    event RegistrationClosed(uint256 nContributors, uint256 seedRevealBlock);
    event SeedRevealed(bytes32 seed);

    constructor(address _operator) {
        operator = _operator;
    }

    function registerContributor(bytes32 datasetHash, string calldata ipfsCID) external payable {
        require(registrationOpen, "ContributorRegistry: registration closed");
        require(msg.value >= MIN_STAKE, "ContributorRegistry: insufficient stake");
        require(contributors[msg.sender].stakedAmount == 0, "ContributorRegistry: already registered");

        contributors[msg.sender] = ContributorInfo({
            datasetHash: datasetHash,
            ipfsCID: ipfsCID,
            stakedAmount: msg.value,
            registeredAtBlock: block.number
        });
        contributorList.push(msg.sender);

        emit ContributorRegistered(msg.sender, datasetHash, ipfsCID);
    }

    function closeRegistration() external {
        require(msg.sender == operator, "ContributorRegistry: not operator");
        require(registrationOpen, "ContributorRegistry: already closed");
        require(contributorList.length > 0, "ContributorRegistry: no contributors");

        registrationOpen = false;
        seedRevealBlock = block.number + SEED_DELAY_BLOCKS;

        emit RegistrationClosed(contributorList.length, seedRevealBlock);
    }

    function revealSeed() external {
        require(!registrationOpen, "ContributorRegistry: registration still open");
        require(seed == bytes32(0), "ContributorRegistry: seed already revealed");
        require(block.number > seedRevealBlock, "ContributorRegistry: seed block not mined yet");

        seed = blockhash(seedRevealBlock);
        require(seed != bytes32(0), "ContributorRegistry: seed block too old, blockhash expired");

        emit SeedRevealed(seed);
    }

    function contributorCount() external view returns (uint256) {
        return contributorList.length;
    }
}
