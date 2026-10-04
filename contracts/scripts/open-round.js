// One-off operator action: open a round for contributor registration.
//
// Rounds are explicit so that "no such round" is a state the chain can express,
// rather than unrelated on-chain state being readable as though it belonged to
// whatever round id a caller happened to ask about.
//
// Usage: ROUND_ID=1 npx hardhat run scripts/open-round.js --network localhost
const hre = require("hardhat");
const { ethers } = hre;
const addresses = require("../deployments/localhost.json");

const ROUND_ID = process.env.ROUND_ID;

async function main() {
  if (!ROUND_ID) throw new Error("set ROUND_ID to the round you are opening");

  const [operator] = await ethers.getSigners();
  const registry = await ethers.getContractAt("ContributorRegistry", addresses.ContributorRegistry, operator);

  if (await registry.roundExists(ROUND_ID)) {
    const open = await registry.registrationOpen(ROUND_ID);
    console.log(`round ${ROUND_ID} already exists (registration ${open ? "open" : "closed"})`);
    return;
  }

  await (await registry.openRound(ROUND_ID)).wait();
  console.log(`round ${ROUND_ID} opened for registration`);
}

main().catch((e) => {
  console.error(e.message ?? e);
  process.exitCode = 1;
});
