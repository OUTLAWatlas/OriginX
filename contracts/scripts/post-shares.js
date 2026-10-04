// One-off operator action: fetch a round's locked split from the oracle and
// post it to ModelMarketplace, which fixes that round's payout percentages
// permanently (PROTOCOL.md s4).
//
// Usage: ROUND_ID=1 npx hardhat run scripts/post-shares.js --network localhost
const hre = require("hardhat");
const { ethers } = hre;
const addresses = require("../deployments/localhost.json");

const ROUND_ID = process.env.ROUND_ID;
const ORACLE_URL = process.env.ORACLE_URL || "http://127.0.0.1:8000";
// The oracle refuses to lock a round whose computation lost a provider dispute.
// Only set this when no dispute game is deployed to check against.
const SKIP_CHAIN_CHECK = process.env.SKIP_CHAIN_CHECK === "true";

async function main() {
  if (!ROUND_ID) throw new Error("set ROUND_ID to the oracle round whose shares you are posting");
  if (!addresses.ModelMarketplace) {
    throw new Error("ModelMarketplace is not in deployments/localhost.json -- redeploy with scripts/deploy.js");
  }

  const url = `${ORACLE_URL}/oracle/rounds/${ROUND_ID}/lock-shares?require_chain=${!SKIP_CHAIN_CHECK}`;
  const res = await fetch(url, { method: "POST" });
  const body = await res.json();
  if (!res.ok) throw new Error(`oracle refused to lock round ${ROUND_ID}: ${body.detail ?? JSON.stringify(body)}`);

  console.log(`round ${ROUND_ID}: ${body.contributors.length} contributors, ${body.total_bps} bps total`);
  if (!body.chain_checked) console.warn("WARNING: dispute gate did not run (chain was unreachable)");

  const [operator] = await ethers.getSigners();
  const marketplace = await ethers.getContractAt("ModelMarketplace", addresses.ModelMarketplace, operator);

  const tx = await marketplace.postShares(ROUND_ID, body.contributors, body.share_bps);
  await tx.wait();

  console.log("posted. on-chain shares:");
  for (const addr of body.contributors) {
    const bps = await marketplace.shareBps(ROUND_ID, addr);
    console.log(`  ${addr} ${bps} bps`);
  }
}

main().catch((e) => {
  console.error(e.message ?? e);
  process.exitCode = 1;
});
