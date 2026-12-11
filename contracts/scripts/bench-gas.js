// Gas benchmark for the two-level bisection dispute game (PRODUCT.md's
// headline claim: a contested valuation resolves on-chain in ~71k gas).
//
// Measures each phase separately across trace lengths and ensemble sizes, so
// the paper can state the terminal cost AND show the bisection count grows as
// log2 rather than linearly -- which is the whole reason this is tractable.
//
// Usage: npx hardhat run scripts/bench-gas.js --network hardhat
const fs = require("fs");
const path = require("path");
const hre = require("hardhat");
const { ethers } = hre;

const MIN_BOND = ethers.parseEther("0.01");
const abiCoder = ethers.AbiCoder.defaultAbiCoder();

// Leaf-only synthetic trees: 8 bytes, sentinel-flagged. The traversal cost
// under test is the contract's, not XGBoost's shape.
function encodeLeafOnlyTree(fixedPointValue) {
  const buf = Buffer.alloc(8);
  buf.writeInt32BE(fixedPointValue, 2);
  buf[6] = 0xff;
  return ethers.hexlify(buf);
}

function keccakPair(a, b) {
  const [x, y] = BigInt(a) <= BigInt(b) ? [a, b] : [b, a];
  return ethers.keccak256(ethers.concat([x, y]));
}

const orderedPair = (a, b) => ethers.keccak256(ethers.concat([a, b]));

function merkleRoot(leaves, pair = keccakPair) {
  let layer = [...leaves];
  while (layer.length & (layer.length - 1)) layer.push(layer[layer.length - 1]);
  while (layer.length > 1) {
    const next = [];
    for (let i = 0; i < layer.length; i += 2) next.push(pair(layer[i], layer[i + 1]));
    layer = next;
  }
  return layer[0];
}

function merkleProof(leaves, index, pair = keccakPair) {
  let layer = [...leaves];
  while (layer.length & (layer.length - 1)) layer.push(layer[layer.length - 1]);
  const proof = [];
  let idx = index;
  while (layer.length > 1) {
    proof.push(layer[idx ^ 1]);
    const next = [];
    for (let i = 0; i < layer.length; i += 2) next.push(pair(layer[i], layer[i + 1]));
    layer = next;
    idx = Math.floor(idx / 2);
  }
  return proof;
}

async function gasOf(txPromise) {
  const receipt = await (await txPromise).wait();
  return Number(receipt.gasUsed);
}

// One full dispute, bisected all the way down to the single on-chain traversal.
async function runDispute(traceSteps, nTrees) {
  const [operator, challenger] = await ethers.getSigners();
  const oracle = operator;

  const modelRegistry = await (await ethers.getContractFactory("ModelRegistry")).deploy(operator.address);
  const disputeGame = await (await ethers.getContractFactory("DisputeGame")).deploy(
    await modelRegistry.getAddress(),
    operator.address
  );

  const trees = Array.from({ length: nTrees }, (_, i) => encodeLeafOnlyTree(10000 + i * 100));
  const treeHashes = trees.map((t) => ethers.keccak256(t));
  const modelLeaves = treeHashes.map((h, i) => ethers.keccak256(abiCoder.encode(["uint256", "bytes32"], [i, h])));
  const modelRoot = merkleRoot(modelLeaves);
  await (await modelRegistry.connect(operator).commitModel(1, modelRoot, nTrees, 6)).wait();

  const inputX = ethers.hexlify(Buffer.from([0, 0]));
  const inputXHash = ethers.keccak256(inputX);

  const tupleHashes = Array.from({ length: traceSteps }, (_, i) =>
    ethers.keccak256(ethers.toUtf8Bytes(`tuple-${i}`))
  );
  const l1Leaves = tupleHashes.map((h, i) => ethers.keccak256(abiCoder.encode(["uint256", "bytes32"], [i, h])));
  const evalRoot = merkleRoot(l1Leaves);

  const gas = { initiate: 0, respond: 0, bisectL1: [], commitL2: 0, bisectL2: [], submitTreeProof: 0 };

  gas.initiate = await gasOf(
    disputeGame.connect(challenger).initiateDispute(1, evalRoot, traceSteps, 0, { value: MIN_BOND })
  );
  const id = 1;
  gas.respond = await gasOf(disputeGame.connect(oracle).respondToDispute(id, { value: MIN_BOND }));

  // Level 1: always contest the left half, converging on step 0.
  let lo = 0;
  let hi = traceSteps;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    gas.bisectL1.push(
      await gasOf(
        disputeGame.connect(challenger).bisectL1(id, mid, tupleHashes[mid], merkleProof(l1Leaves, mid), true)
      )
    );
    hi = mid;
  }

  const l2Leaves = Array.from({ length: nTrees }, (_, i) =>
    ethers.keccak256(abiCoder.encode(["uint256", "int256"], [i, 10000 + i * 100]))
  );
  const partialSumRoot = merkleRoot(l2Leaves, orderedPair);
  gas.commitL2 = await gasOf(disputeGame.connect(oracle).commitL2(id, partialSumRoot, inputXHash));

  // Level 2: contest the right half, converging on the last tree index.
  let lo2 = 0;
  let hi2 = nTrees;
  while (hi2 - lo2 > 1) {
    const mid = Math.floor((lo2 + hi2) / 2);
    gas.bisectL2.push(
      await gasOf(disputeGame.connect(challenger).bisectL2(id, mid, 10000 + mid * 100, merkleProof(l2Leaves, mid, orderedPair), false))
    );
    lo2 = mid;
  }

  const isolated = lo2;
  gas.submitTreeProof = await gasOf(
    disputeGame
      .connect(oracle)
      .submitTreeProof(
        id,
        trees[isolated],
        merkleProof(modelLeaves, isolated),
        inputX,
        10000 + isolated * 100,
        merkleProof(l2Leaves, isolated, orderedPair)
      )
  );

  const sum = (xs) => xs.reduce((a, b) => a + b, 0);
  const total =
    gas.initiate + gas.respond + sum(gas.bisectL1) + gas.commitL2 + sum(gas.bisectL2) + gas.submitTreeProof;

  return {
    trace_steps: traceSteps,
    n_trees: nTrees,
    l1_rounds: gas.bisectL1.length,
    l2_rounds: gas.bisectL2.length,
    gas: {
      initiate: gas.initiate,
      respond: gas.respond,
      bisect_l1_each: gas.bisectL1,
      bisect_l1_total: sum(gas.bisectL1),
      commit_l2: gas.commitL2,
      bisect_l2_each: gas.bisectL2,
      bisect_l2_total: sum(gas.bisectL2),
      // The headline figure: replaying exactly one tree on-chain.
      submit_tree_proof: gas.submitTreeProof,
      total_round_trip: total,
    },
  };
}

async function main() {
  const cases = [
    [8, 2],
    [64, 8],
    [512, 32],
    [4096, 128],
    [36864, 150], // a realistic round: K=256 permutations x 144 steps, max ensemble
  ];

  const results = [];
  for (const [traceSteps, nTrees] of cases) {
    const r = await runDispute(traceSteps, nTrees);
    results.push(r);
    console.log(
      `trace=${String(traceSteps).padStart(6)} trees=${String(nTrees).padStart(4)} | ` +
        `L1 rounds=${String(r.l1_rounds).padStart(2)} L2 rounds=${String(r.l2_rounds).padStart(2)} | ` +
        `terminal=${String(r.gas.submit_tree_proof).padStart(7)} gas | ` +
        `total=${String(r.gas.total_round_trip).padStart(8)} gas`
    );
  }

  const outDir = path.join(__dirname, "..", "..", "oracle", "eval", "results");
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(
    path.join(outDir, "gas_benchmark.json"),
    JSON.stringify({ target_gas: 96000, cases: results }, null, 2)
  );
  console.log(`\nwrote ${path.join(outDir, "gas_benchmark.json")}`);
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
