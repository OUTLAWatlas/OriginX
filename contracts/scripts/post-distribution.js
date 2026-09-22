// One-off operator action: fund the distributor and post a reward root.
// Usage: npx hardhat run scripts/post-distribution.js --network localhost
const hre = require("hardhat");
const { ethers } = hre;
const addresses = require("../deployments/localhost.json");

const REWARD_ROOT = process.env.REWARD_ROOT;

async function main() {
  if (!REWARD_ROOT) throw new Error("set REWARD_ROOT env var to the oracle's finalize-distribution reward_root");

  const [operator] = await ethers.getSigners();
  const token = await ethers.getContractAt("TestToken", addresses.RewardToken, operator);
  const distributor = await ethers.getContractAt("MerkleDistributor", addresses.MerkleDistributor, operator);

  const fundTx = await token.transfer(addresses.MerkleDistributor, ethers.parseEther("10"));
  await fundTx.wait();

  const postTx = await distributor.postDistribution(REWARD_ROOT);
  await postTx.wait();

  console.log("funded + posted:", REWARD_ROOT);
  console.log("on-chain merkleRoot():", await distributor.merkleRoot());
  console.log("distributor balance:", (await token.balanceOf(addresses.MerkleDistributor)).toString());
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
