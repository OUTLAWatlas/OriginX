require("@nomicfoundation/hardhat-toolbox");

/** @type {import("hardhat/config").HardhatUserConfig} */
module.exports = {
  solidity: {
    version: "0.8.20",
    settings: { optimizer: { enabled: true, runs: 200 }, viaIR: true },
  },
  // `npx hardhat verify --network baseSepolia <address> <args...>` publishes the
  // source, so anyone can read what they are being asked to trust. A Basescan
  // API key is free.
  etherscan: {
    apiKey: { baseSepolia: process.env.BASESCAN_API_KEY || "" },
    customChains: [
      {
        network: "baseSepolia",
        chainId: 84532,
        urls: {
          apiURL: "https://api-sepolia.basescan.org/api",
          browserURL: "https://sepolia.basescan.org",
        },
      },
    ],
  },
  networks: {
    hardhat: {},
    localhost: {
      url: "http://127.0.0.1:8545",
    },
    // Public testnets. Set DEPLOYER_KEY, and the matching RPC URL, to deploy:
    // the key stays in the environment, since nothing here reads a keystore.
    //
    // Prefer baseSepolia. Deploying the system costs about 8.04M gas, which on
    // L1 Sepolia is a sizeable slice of a day's faucet drip and on an L2 is
    // negligible -- one faucet claim covers the deployment and many disputes.
    baseSepolia: {
      url: process.env.BASE_SEPOLIA_RPC_URL || "https://sepolia.base.org",
      accounts: process.env.DEPLOYER_KEY ? [process.env.DEPLOYER_KEY] : [],
      chainId: 84532,
    },
    sepolia: {
      url: process.env.SEPOLIA_RPC_URL || "",
      accounts: process.env.DEPLOYER_KEY ? [process.env.DEPLOYER_KEY] : [],
      chainId: 11155111,
    },
  },
};
