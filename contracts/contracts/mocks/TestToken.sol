// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @notice Mint-on-deploy ERC20 for local tests only -- not part of the protocol.
contract TestToken is ERC20 {
    constructor(uint256 initialSupply) ERC20("Test Reward Token", "TRT") {
        _mint(msg.sender, initialSupply);
    }
}
