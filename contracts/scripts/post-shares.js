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


// The oracle gates privileged actions on an operator signature, so sign the
// same canonical message its auth module recovers.
async function operatorSignature(signer, action, roundId) {
  return signer.signMessage(`OriginX operator
action: ${action}
round: ${roundId}`);
}

async function main() {
  if (!ROUND_ID) throw new Error("set ROUND_ID to the oracle round whose shares you are posting");
  if (!addresses.ModelMarketplace) {
    throw new Error("ModelMarketplace is not in deployments/localhost.json -- redeploy with scripts/deploy.js");
  }

  const [operator] = await ethers.getSigners();
  const marketplace = await ethers.getContractAt("ModelMarketplace", addresses.ModelMarketplace, operator);

  // The trace root binds this split to the round it came from, so a dispute
  // about some other round cannot be used to refund a purchase made here.
  const statusRes = await fetch(`${ORACLE_URL}/oracle/rounds/${ROUND_ID}`);
  const status = await statusRes.json();
  if (!statusRes.ok) throw new Error(`oracle: ${status.detail ?? JSON.stringify(status)}`);
  if (!status.eval_trace_root) throw new Error(`round ${ROUND_ID} has no evaluation trace root yet`);

  // A split can only lock after its challenge window, so the first run
  // publishes the result and a later run posts the shares.
  const proposed = await marketplace.proposedRoot(ROUND_ID);
  if (proposed.toLowerCase() !== status.eval_trace_root.toLowerCase()) {
    await (await marketplace.proposeResult(ROUND_ID, status.eval_trace_root)).wait();
    console.log(`result published; run again once the challenge window closes`);
    return;
  }
  const lockableAt = (await marketplace.proposedAt(ROUND_ID)) + (await marketplace.CHALLENGE_WINDOW());
  const now = BigInt((await ethers.provider.getBlock("latest")).timestamp);
  if (now < lockableAt) {
    console.log(`challenge window open for ${lockableAt - now} more seconds`);
    return;
  }

  const sig = await operatorSignature(operator, "lock-shares", ROUND_ID);
  const url =
    `${ORACLE_URL}/oracle/rounds/${ROUND_ID}/lock-shares` +
    `?require_chain=${!SKIP_CHAIN_CHECK}&operator_signature=${sig}`;
  const res = await fetch(url, { method: "POST" });
  const body = await res.json();
  if (!res.ok) throw new Error(`oracle refused to lock round ${ROUND_ID}: ${body.detail ?? JSON.stringify(body)}`);

  console.log(`round ${ROUND_ID}: ${body.contributors.length} contributors, ${body.total_bps} bps total`);
  if (!body.chain_checked) console.warn("WARNING: dispute gate did not run (chain was unreachable)");

  // The split itself is not an argument: postShares derives it on-chain from
  // the totals committed to ModelRegistry. The oracle's lock-shares call above
  // still runs its own gates (disputes lost, precision), and its numbers are
  // the ones to compare against -- but what gets posted is the chain's.
  const tx = await marketplace.postShares(ROUND_ID, status.eval_trace_root);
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
