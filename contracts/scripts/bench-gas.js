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
const { MIN_BOND, buildRound, player } = require("../test/helpers/dispute");

async function gasOf(txPromise) {
  const receipt = await (await txPromise).wait();
  return Number(receipt.gasUsed);
}

const sum = (xs) => xs.reduce((a, b) => a + b, 0);

// One full dispute, bisected all the way down to the single on-chain traversal.
async function runDispute(traceSteps, nTrees, nPoints = 100) {
  const [operator, challenger] = await ethers.getSigners();

  const modelRegistry = await (await ethers.getContractFactory("ModelRegistry")).deploy(operator.address);
  const disputeGame = await (await ethers.getContractFactory("DisputeGame")).deploy(
    await modelRegistry.getAddress(),
    operator.address
  );
  const round = buildRound({ nTrees, nPoints, nSteps: traceSteps });
  await (await modelRegistry.commitValidationSet(1, round.validationHash)).wait();
  const game = player(disputeGame, round, challenger, operator);

  const initiate = await gasOf(game.open());
  const respond = await gasOf(game.respond());
  const l1 = [];
  for (const tx of await game.bisectTrace()) l1.push(await gasOf(tx));

  const reveal = await gasOf(game.reveal());
  const challenge = await gasOf(game.challengePoint(1));
  const sums = round.trueSums[1];
  const commit = await gasOf(game.commitSums(sums));
  const l2 = [];
  for (const tx of await game.bisectSums(sums, nTrees - 1)) l2.push(await gasOf(tx));
  const terminal = await gasOf(game.prove(sums, nTrees - 1, 1));

  return {
    trace_steps: traceSteps,
    n_trees: nTrees,
    n_points: nPoints,
    l1_rounds: l1.length,
    l2_rounds: l2.length,
    gas: {
      initiate,
      respond,
      bisect_l1_each: l1,
      bisect_l1_total: sum(l1),
      // Recomputes the AUC on-chain, so it grows with the validation set.
      reveal_step: reveal,
      challenge_point: challenge,
      commit_l2: commit,
      bisect_l2_each: l2,
      bisect_l2_total: sum(l2),
      // Replaying exactly one tree on-chain.
      submit_tree_proof: terminal,
      total_round_trip: initiate + respond + sum(l1) + reveal + challenge + commit + sum(l2) + terminal,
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
        `terminal=${String(r.gas.submit_tree_proof).padStart(7)} reveal=${r.gas.reveal_step} | ` +
        `total=${String(r.gas.total_round_trip).padStart(8)} gas`
    );
  }

  // The reveal depends on the validation set size, not the trace or ensemble.
  const reveal_by_points = [];
  for (const n of [16, 64, 128, 256]) {
    const r = await runDispute(8, 2, n);
    reveal_by_points.push({ n_points: n, reveal: r.gas.reveal_step, challenge: r.gas.challenge_point });
    console.log(`points=${n} reveal=${r.gas.reveal_step} challenge=${r.gas.challenge_point}`);
  }

  const outDir = path.join(__dirname, "..", "..", "oracle", "eval", "results");
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(
    path.join(outDir, "gas_benchmark.json"),
    JSON.stringify({ target_gas: 96000, cases: results, reveal_by_points }, null, 2)
  );
  console.log(`\nwrote ${path.join(outDir, "gas_benchmark.json")}`);
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
