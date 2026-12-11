// One-off operator action: publish a round's model commitment on-chain.
//
// The oracle computes the model's Merkle root when a round is created, but
// that lives in the oracle's memory. DisputeGame reads nTrees and the model
// root from ModelRegistry, so until this runs, a dispute cannot bisect the
// trees: it reads nTrees as 0 and the level-two interval collapses to [0, 0).
//
// Usage: ROUND_ID=1 npx hardhat run scripts/commit-model.js --network localhost
const hre = require("hardhat");
const { ethers } = hre;
const addresses = require("../deployments/localhost.json");

const ROUND_ID = process.env.ROUND_ID;
const ORACLE_URL = process.env.ORACLE_URL || "http://127.0.0.1:8000";

async function main() {
  if (!ROUND_ID) throw new Error("set ROUND_ID to the oracle round whose model you are committing");

  const res = await fetch(`${ORACLE_URL}/oracle/rounds/${ROUND_ID}`);
  const round = await res.json();
  if (!res.ok) throw new Error(`oracle: ${round.detail ?? JSON.stringify(round)}`);

  const [operator] = await ethers.getSigners();
  const registry = await ethers.getContractAt("ModelRegistry", addresses.ModelRegistry, operator);

  // Disputes are scored against this, so without it none can open.
  if (!round.validation_hash) {
    console.warn("the oracle has no validation set for this round yet; not committed");
  } else if (BigInt(await registry.validationHash(ROUND_ID)) === 0n) {
    await (await registry.commitValidationSet(ROUND_ID, round.validation_hash)).wait();
    console.log(`committed round ${ROUND_ID}'s validation set`);
  }

  if (await registry.isCommitted(ROUND_ID)) {
    const existing = await registry.models(ROUND_ID);
    if (existing.merkleRoot.toLowerCase() === round.model_root.toLowerCase()) {
      console.log(`already committed: ${existing.nTrees} trees, root ${existing.merkleRoot}`);
      return;
    }
    // A round's model is write-once; a different model means a different round.
    throw new Error(
      `round ${ROUND_ID} already holds a different model (${existing.merkleRoot}).`,
    );
  }

  const tx = await registry.commitModel(ROUND_ID, round.model_root, round.n_trees, 6);
  await tx.wait();

  const committed = await registry.models(ROUND_ID);
  console.log(`committed round ${ROUND_ID}: ${committed.nTrees} trees, root ${committed.merkleRoot}`);
}

main().catch((e) => {
  console.error(e.message ?? e);
  process.exitCode = 1;
});
