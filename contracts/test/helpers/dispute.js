// Builds one disputable round and plays the game's moves, for the tests and the
// gas benchmark.
//
// The round is real end to end: contributors register and stake, the seed comes
// from a blockhash, and the trace is derived from that seed, because DisputeGame
// checks a step's contributor against the permutation the seed implies.
//
// Scores depend only on the coalition's size, via the threshold of the model's
// one split tree. That is enough to give each position a different marginal
// contribution, which is what a shares dispute is about.
const { ethers } = require("hardhat");
const { orderedPair, merkleRoot, merkleProof } = require("./merkle");

const abi = ethers.AbiCoder.defaultAbiCoder();
const hash = (types, values) => ethers.keccak256(abi.encode(types, values));
const MIN_BOND = ethers.parseEther("0.01");
const MIN_STAKE = ethers.parseEther("0.01");
const EMPTY_SCORE = 500_000n;

const KIND = { PROVIDER: 0, BUYER: 1, SHARES: 2 };

// ---------------------------------------------------------------- permutations

/** Mirrors contracts/contracts/Permutation.sol and the oracle's Python. */
function permutation(seed, round, n) {
  const perm = [...Array(n).keys()];
  for (let i = n; i > 1; i--) {
    const draw = BigInt(hash(["bytes32", "uint256", "uint256"], [seed, round, i - 1]));
    const j = Number(draw % BigInt(i));
    [perm[i - 1], perm[j]] = [perm[j], perm[i - 1]];
  }
  return perm;
}

// ----------------------------------------------------------------- tiny models

function node({ feature = 0, value, left = 0xff, right = 0 }) {
  const buf = Buffer.alloc(8);
  buf.writeUInt16BE(feature, 0);
  buf.writeInt32BE(value, 2);
  buf[6] = left;
  buf[7] = right;
  return buf;
}

const leafTree = (value) => ethers.hexlify(node({ value }));
/** x0 <= threshold gives -30000, otherwise +30000. */
const splitTree = (threshold) =>
  ethers.hexlify(
    Buffer.concat([node({ value: threshold, left: 1, right: 2 }), node({ value: -30000 }), node({ value: 30000 })])
  );

// [uint16 nFeatures][int32 x0]
function encodeInput(x0) {
  const buf = Buffer.alloc(6);
  buf.writeUInt16BE(1, 0);
  buf.writeInt32BE(x0, 2);
  return ethers.hexlify(buf);
}

/** Must match DisputeGame._auc and the oracle's auc_score. */
function auc(predictions, labels) {
  let halfWins = 0n;
  let pairs = 0n;
  predictions.forEach((p, i) => {
    if (!labels[i]) return;
    predictions.forEach((q, j) => {
      if (labels[j]) return;
      pairs += 1n;
      halfWins += p > q ? 2n : p === q ? 1n : 0n;
    });
  });
  return (halfWins * 1_000_000n) / (2n * pairs);
}

// ------------------------------------------------------- position-bound proofs

const sumLeaves = (sums) => sums.map((s, i) => hash(["uint256", "int256"], [i, s]));
const sumRoot = (sums) => merkleRoot(sumLeaves(sums), orderedPair);
const sumProof = (sums, i) => merkleProof(sumLeaves(sums), i, orderedPair);

// ------------------------------------------------------------------- the round

/**
 * Deploys a round and derives its trace from the seed the chain produced.
 *
 * Each option is one lie a dispute is meant to catch:
 *   `scoreLie: {step, score}`             a score its predictions do not give
 *   `predictionLie: {step, point, value}` a prediction its model does not give
 *   `totalsLie: {contributor, delta}`     a payout total the trace does not give
 */
async function setupRound({
  n = 3,
  kRounds = 2,
  nTrees = 2,
  nPoints = 4,
  roundId = 1,
  scoreLie,
  predictionLie,
  totalsLie,
  /** Commit these totals instead of the trace's, for apportionment tests. */
  overrideTotals,
  permutationLie = false,
  commitTotals = true,
  treasury,
} = {}) {
  const signers = await ethers.getSigners();
  const [operator, challenger] = signers;
  // Contributors come after the operator, the challenger and the buyer, so the
  // marketplace tests can keep using those for their own roles.
  const contributorSigners = signers.slice(3, 3 + n);
  if (contributorSigners.length < n) throw new Error(`need ${n + 3} signers`);

  const modelRegistry = await (await ethers.getContractFactory("ModelRegistry")).deploy(operator.address);
  const contributorRegistry = await (await ethers.getContractFactory("ContributorRegistry")).deploy(operator.address);
  const disputeGame = await (
    await ethers.getContractFactory("DisputeGame")
  ).deploy(
    await modelRegistry.getAddress(),
    await contributorRegistry.getAddress(),
    treasury ?? operator.address
  );

  await contributorRegistry.openRound(roundId);
  for (const [i, who] of contributorSigners.entries()) {
    await contributorRegistry
      .connect(who)
      .registerContributor(roundId, ethers.id(`dataset-${i}`), `cid-${i}`, { value: MIN_STAKE });
    // Admission order is the contributor order the trace and the split use.
    await contributorRegistry.admitContributor(roundId, who.address, 900_000, ethers.id(`admission-${i}`));
  }
  await contributorRegistry.closeRegistration(roundId);
  await ethers.provider.send("hardhat_mine", ["0x3"]);
  await contributorRegistry.revealSeed(roundId);
  const seed = await contributorRegistry.seed(roundId);

  // --- the validation set, committed on-chain
  const xs = Array.from({ length: nPoints }, (_, i) => (i < nPoints / 2 ? -1 : 1) * (10000 + 10000 * (i % 2)));
  const labels = xs.map((x) => (x > 0 ? 1 : 0));
  const inputs = xs.map(encodeInput);
  const inputHashes = inputs.map((x) => ethers.keccak256(x));
  const labelBytes = ethers.hexlify(Uint8Array.from(labels));
  const validationHash = hash(["bytes32[]", "bytes"], [inputHashes, labelBytes]);
  await modelRegistry.commitValidationSet(roundId, validationHash);

  // --- one model per coalition size: a sharper split as the coalition grows
  const thresholdFor = (size) => (size <= 1 ? 25000 : size === 2 ? -15000 : 0);
  const modelFor = (size) => {
    const threshold = thresholdFor(size);
    const trees = [splitTree(threshold)];
    for (let t = 1; t < nTrees; t++) trees.push(leafTree(1000 * t));
    const treeLeaves = trees.map((tree, i) => hash(["uint256", "bytes32"], [i, ethers.keccak256(tree)]));
    // A leaf tree shifts every prediction by the same amount, so extra trees
    // move the predictions without changing their order -- or the AUC.
    const sumsFor = (x) => {
      let total = 0n;
      return trees.map((_, i) => (total += i === 0 ? (x > threshold ? 30000n : -30000n) : BigInt(1000 * i)));
    };
    return {
      trees,
      treeLeaves,
      modelRoot: merkleRoot(treeLeaves),
      sumsFor,
      predictions: xs.map((x) => sumsFor(x).at(-1)),
    };
  };
  const models = Array.from({ length: n + 1 }, (_, size) => (size === 0 ? null : modelFor(size)));

  // --- the trace: one step per (permutation, position)
  // `permutationLie` evaluates contributors in an order the seed did not pick,
  // while still committing them at the right trace indices.
  const perms = Array.from({ length: kRounds }, (_, k) => {
    const perm = permutation(seed, k, n);
    return permutationLie ? [...perm.slice(1), perm[0]] : perm;
  });
  const steps = [];
  const stepModels = [];
  const stepPredictions = [];
  for (const [k, perm] of perms.entries()) {
    for (const [position, contributor] of perm.entries()) {
      const index = k * n + position;
      const model = models[position + 1];
      const predictions = [...model.predictions];
      if (predictionLie && predictionLie.step === index) predictions[predictionLie.point] = predictionLie.value;
      const score = scoreLie && scoreLie.step === index ? scoreLie.score : auc(predictions, labels);
      steps.push({
        permutation: k,
        position,
        contributor,
        score,
        modelRoot: model.modelRoot,
        nTrees,
        predictionsHash: hash(["int256[]"], [predictions]),
      });
      stepModels.push(model);
      stepPredictions.push(predictions);
    }
  }

  const tupleHashes = steps.map((s) =>
    hash(
      ["uint256", "uint256", "uint256", "uint256", "bytes32", "uint256", "bytes32"],
      [s.permutation, s.position, s.contributor, s.score, s.modelRoot, s.nTrees, s.predictionsHash]
    )
  );
  const traceLeaves = tupleHashes.map((h, i) => hash(["uint256", "bytes32"], [i, h]));
  const traceRoot = merkleRoot(traceLeaves, orderedPair);

  // --- marginals, and the totals the payout split is derived from
  const marginalAt = (k, position) => {
    const index = k * n + position;
    const before = position === 0 ? EMPTY_SCORE : steps[index - 1].score;
    return steps[index].score - before;
  };
  const marginals = Array.from({ length: n }, (_, i) => perms.map((perm, k) => marginalAt(k, perm.indexOf(i))));
  const totals = marginals.map((ms) => ms.reduce((a, b) => a + b, 0n));
  const committedTotals = (
    overrideTotals ?? totals.map((t, i) => (totalsLie && totalsLie.contributor === i ? t + totalsLie.delta : t))
  ).map(BigInt);
  if (commitTotals) await modelRegistry.commitTotals(roundId, committedTotals);

  /**
   * Cumulative marginals for one contributor: what a shares dispute bisects.
   * `endAtCommitted` makes the last one the total the oracle committed, which it
   * must, so a false total forces a false step somewhere in the run.
   */
  const cumulative = (contributor, endAtCommitted = true) => {
    let running = 0n;
    const sums = marginals[contributor].map((m) => (running += m));
    if (endAtCommitted) sums[sums.length - 1] = committedTotals[contributor];
    return sums;
  };

  return {
    modelRegistry,
    contributorRegistry,
    disputeGame,
    operator,
    challenger,
    contributorSigners,
    roundId,
    seed,
    n,
    kRounds,
    nTrees,
    xs,
    /** The step model's running total after each tree, for one validation point. */
    pointSums: (step, point) => stepModels[step].sumsFor(xs[point]),
    labels,
    labelBytes,
    inputs,
    inputHashes,
    validationHash,
    perms,
    steps,
    stepModels,
    stepPredictions,
    tupleHashes,
    traceRoot,
    totals,
    committedTotals,
    marginals,
    cumulative,
    traceProof: (i) => merkleProof(traceLeaves, i, orderedPair),
  };
}

// ------------------------------------------------------------------- the moves

const NO_STEP = {
  permutation: 0,
  position: 0,
  contributor: 0,
  score: 0,
  modelRoot: ethers.ZeroHash,
  nTrees: 0,
  predictionsHash: ethers.ZeroHash,
};

/** Moves for one dispute on a round from setupRound. */
function player(r, { challenger = r.challenger, oracle = r.operator, id = 1 } = {}) {
  const game = r.disputeGame;
  const p = {
    open: (kind = KIND.PROVIDER, subject = 0, roundId = r.roundId) =>
      game.connect(challenger).initiateDispute(roundId, r.traceRoot, r.steps.length, kind, subject, { value: MIN_BOND }),
    respond: () => game.connect(oracle).respondToDispute(id, { value: MIN_BOND }),

    /** Bisects the trace until `target` is the isolated step. */
    bisectTrace: async (target = 0) => {
      const txs = [];
      let [lo, hi] = [0, r.steps.length];
      while (hi - lo > 1) {
        const mid = Math.floor((lo + hi) / 2);
        const left = target < mid;
        txs.push(await game.connect(challenger).bisectL1(id, mid, r.tupleHashes[mid], r.traceProof(mid), left));
        if (left) hi = mid;
        else lo = mid;
      }
      return txs;
    },

    reveal: (step = 0, from = oracle) =>
      game
        .connect(from)
        .revealStep(id, r.steps[step], r.stepPredictions[step], r.inputHashes, r.labelBytes, r.traceProof(step)),

    challengePoint: (point, step = 0) =>
      game.connect(challenger).challengePoint(id, point, r.stepPredictions[step], r.inputHashes, r.labelBytes),

    commitSums: (sums, from = oracle) => game.connect(from).commitL2(id, sumRoot(sums), sumProof(sums, sums.length - 1)),

    /** Bisects Level 2 until `target` is isolated. */
    bisectSums: async (sums, target) => {
      const txs = [];
      let [lo, hi] = [0, sums.length];
      while (hi - lo > 1) {
        const mid = Math.floor((lo + hi) / 2);
        const left = target < mid;
        txs.push(await game.connect(challenger).bisectL2(id, mid, sums[mid - 1], sumProof(sums, mid - 1), left));
        if (left) hi = mid;
        else lo = mid;
      }
      return txs;
    },

    proveTree: (sums, tree, point, step = 0, from = oracle) =>
      game
        .connect(from)
        .submitTreeProof(
          id,
          r.stepModels[step].trees[tree],
          merkleProof(r.stepModels[step].treeLeaves, tree),
          r.inputs[point],
          tree === 0 ? 0n : sums[tree - 1],
          tree === 0 ? [] : sumProof(sums, tree - 1),
          sums[tree],
          sumProof(sums, tree)
        ),

    /** Terminal move of a shares dispute, for the isolated permutation `k`. */
    proveMarginal: (contributor, k, sums, from = oracle) => {
      const position = r.perms[k].indexOf(contributor);
      const at = k * r.n + position;
      return game
        .connect(from)
        .proveMarginal(
          id,
          r.steps[at],
          r.traceProof(at),
          position > 0 ? r.steps[at - 1] : NO_STEP,
          position > 0 ? r.traceProof(at - 1) : [],
          k === 0 ? 0n : sums[k - 1],
          k === 0 ? [] : sumProof(sums, k - 1),
          sums[k],
          sumProof(sums, k)
        );
    },

    /** open -> respond -> bisect to `target`. */
    async toReveal(target = 0) {
      await p.open();
      await p.respond();
      await p.bisectTrace(target);
    },
  };
  return p;
}

module.exports = {
  MIN_BOND,
  MIN_STAKE,
  EMPTY_SCORE,
  KIND,
  setupRound,
  player,
  permutation,
  sumRoot,
  sumProof,
  auc,
};
