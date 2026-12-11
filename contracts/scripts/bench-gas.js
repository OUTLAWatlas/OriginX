// Measures a full dispute, bisected down to the single on-chain traversal, and
// writes the numbers the paper's gas figure is drawn from.
const fs = require("fs");
const path = require("path");
const hre = require("hardhat");
const { setupRound, player, KIND } = require("../test/helpers/dispute");

async function gasOf(txPromise) {
  const receipt = await (await txPromise).wait();
  return Number(receipt.gasUsed);
}

const sum = (xs) => xs.reduce((a, b) => a + b, 0);

/** One model dispute: bisect the trace, check the score, replay one tree. */
async function runDispute(kRounds, nTrees, nPoints = 100, n = 3) {
  const r = await setupRound({ n, kRounds, nTrees, nPoints });
  const game = player(r);

  const initiate = await gasOf(game.open());
  const respond = await gasOf(game.respond());
  const l1 = [];
  for (const tx of await game.bisectTrace(0)) l1.push(await gasOf(tx));

  const reveal = await gasOf(game.reveal(0));
  const challenge = await gasOf(game.challengePoint(0, 0));
  const sums = r.pointSums(0, 0);
  const commit = await gasOf(game.commitSums(sums));
  const l2 = [];
  for (const tx of await game.bisectSums(sums, nTrees - 1)) l2.push(await gasOf(tx));
  const terminal = await gasOf(game.proveTree(sums, nTrees - 1, 0, 0));

  return {
    trace_steps: r.steps.length,
    n_trees: nTrees,
    n_points: nPoints,
    l1_rounds: l1.length,
    l2_rounds: l2.length,
    gas: {
      initiate,
      respond,
      bisect_l1_each: l1,
      bisect_l1_total: sum(l1),
      // Recomputes the AUC on-chain, so this one grows with the validation set.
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

/** One shares dispute: bisect the permutations, check one marginal. */
async function runSharesDispute(kRounds, n = 3) {
  const r = await setupRound({ n, kRounds });
  const subject = r.totals.findIndex((t) => t > 0n);
  const game = player(r);

  const initiate = await gasOf(game.open(KIND.SHARES, subject));
  const respond = await gasOf(game.respond());
  const sums = r.cumulative(subject);
  const commit = await gasOf(game.commitSums(sums));
  const l2 = [];
  for (const tx of await game.bisectSums(sums, kRounds - 1)) l2.push(await gasOf(tx));
  const terminal = await gasOf(game.proveMarginal(subject, kRounds - 1, sums));

  return {
    permutations: kRounds,
    trace_steps: r.steps.length,
    l2_rounds: l2.length,
    gas: {
      initiate,
      respond,
      commit_l2: commit,
      bisect_l2_total: sum(l2),
      prove_marginal: terminal,
      total_round_trip: initiate + respond + commit + sum(l2) + terminal,
    },
  };
}

async function main() {
  // [permutations, trees]: the trace is 3 contributors x permutations.
  const cases = [
    [3, 2],
    [21, 8],
    [171, 32],
    [1365, 128],
    [12288, 150],
  ];

  const results = [];
  for (const [kRounds, nTrees] of cases) {
    const r = await runDispute(kRounds, nTrees);
    results.push(r);
    console.log(
      `trace=${String(r.trace_steps).padStart(6)} trees=${String(nTrees).padStart(4)} | ` +
        `L1 rounds=${String(r.l1_rounds).padStart(2)} L2 rounds=${String(r.l2_rounds).padStart(2)} | ` +
        `terminal=${String(r.gas.submit_tree_proof).padStart(7)} reveal=${r.gas.reveal_step} | ` +
        `total=${String(r.gas.total_round_trip).padStart(8)} gas`
    );
  }

  // The reveal depends on the validation set size, not on the trace or ensemble.
  const reveal_by_points = [];
  for (const nPoints of [16, 64, 128, 256]) {
    const r = await runDispute(3, 2, nPoints);
    reveal_by_points.push({ n_points: nPoints, reveal: r.gas.reveal_step, challenge: r.gas.challenge_point });
    console.log(`points=${nPoints} reveal=${r.gas.reveal_step} challenge=${r.gas.challenge_point}`);
  }

  // The dispute over the payout split itself.
  const shares = [];
  for (const kRounds of [4, 32, 256, 2048]) {
    const r = await runSharesDispute(kRounds);
    shares.push(r);
    console.log(
      `permutations=${String(kRounds).padStart(5)} | L2 rounds=${String(r.l2_rounds).padStart(2)} | ` +
        `marginal=${String(r.gas.prove_marginal).padStart(7)} total=${r.gas.total_round_trip} gas`
    );
  }

  const outDir = path.join(__dirname, "..", "..", "oracle", "eval", "results");
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(
    path.join(outDir, "gas_benchmark.json"),
    JSON.stringify({ target_gas: 96000, cases: results, reveal_by_points, shares_disputes: shares }, null, 2)
  );
  console.log(`\nwrote ${path.join(outDir, "gas_benchmark.json")}`);
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
