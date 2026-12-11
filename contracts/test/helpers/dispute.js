// Builds one disputable round and plays the game's moves, for the tests and the
// gas benchmark. Tree 0 splits on feature 0 so the AUC is non-trivial; every
// other tree is a single leaf.
const { ethers } = require("hardhat");
const { orderedPair, merkleRoot, merkleProof } = require("./merkle");

const abi = ethers.AbiCoder.defaultAbiCoder();
const hash = (types, values) => ethers.keccak256(abi.encode(types, values));
const MIN_BOND = ethers.parseEther("0.01");

function node({ feature = 0, value, left = 0xff, right = 0 }) {
  const buf = Buffer.alloc(8);
  buf.writeUInt16BE(feature, 0);
  buf.writeInt32BE(value, 2);
  buf[6] = left;
  buf[7] = right;
  return buf;
}
const leafTree = (value) => ethers.hexlify(node({ value }));
// x0 <= 0 gives -30000, otherwise +30000.
const splitTree = ethers.hexlify(
  Buffer.concat([node({ value: 0, left: 1, right: 2 }), node({ value: -30000 }), node({ value: 30000 })])
);

// [uint16 nFeatures][int32 x0]
function encodeInput(x0) {
  const buf = Buffer.alloc(6);
  buf.writeUInt16BE(1, 0);
  buf.writeInt32BE(x0, 2);
  return ethers.hexlify(buf);
}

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

const sumLeaves = (sums) => sums.map((s, i) => hash(["uint256", "int256"], [i, s]));
const sumRoot = (sums) => merkleRoot(sumLeaves(sums), orderedPair);
const sumProof = (sums, i) => merkleProof(sumLeaves(sums), i, orderedPair);

/**
 * `lieAbout: { point, value }` replaces one prediction, as a dishonest oracle
 * would. `score` overrides the claimed score; by default it follows from the
 * (possibly false) predictions.
 */
function buildRound({ nTrees = 2, nPoints = 4, nSteps = 4, lieAbout, score, salt = 0 } = {}) {
  const trees = [splitTree, ...Array.from({ length: nTrees - 1 }, (_, i) => leafTree(20000 + i * 100))];
  const treeLeaves = trees.map((t, i) => hash(["uint256", "bytes32"], [i, ethers.keccak256(t)]));
  const modelRoot = merkleRoot(treeLeaves);

  const xs = Array.from({ length: nPoints }, (_, i) => (i % 2 ? 1 : -1) * (10000 + i));
  const inputs = xs.map(encodeInput);
  const inputHashes = inputs.map((x) => ethers.keccak256(x));
  const labelList = xs.map((x) => (x > 0 ? 1 : 0));
  const labels = ethers.hexlify(Uint8Array.from(labelList));
  const validationHash = hash(["bytes32[]", "bytes"], [inputHashes, labels]);

  // The model's true running sum after each tree, per point.
  const trueSums = xs.map((x) => {
    let total = 0n;
    return trees.map((_, i) => (total += i === 0 ? (x > 0 ? 30000n : -30000n) : BigInt(20000 + (i - 1) * 100)));
  });
  const predictions = trueSums.map((s) => s[s.length - 1]);
  if (lieAbout) predictions[lieAbout.point] = lieAbout.value;
  const claimedScore = score ?? auc(predictions, labelList);

  const steps = Array.from({ length: nSteps }, (_, i) => ({
    permutation: salt + i, // `salt` gives a second round a different trace
    position: 0,
    contributor: 0,
    score: claimedScore,
    modelRoot,
    nTrees,
    predictionsHash: hash(["int256[]"], [predictions]),
  }));
  const tupleHashes = steps.map((s) =>
    hash(
      ["uint256", "uint256", "uint256", "uint256", "bytes32", "uint256", "bytes32"],
      [s.permutation, s.position, s.contributor, s.score, s.modelRoot, s.nTrees, s.predictionsHash]
    )
  );
  const traceLeaves = tupleHashes.map((h, i) => hash(["uint256", "bytes32"], [i, h]));

  return {
    trees,
    treeLeaves,
    modelRoot,
    inputs,
    inputHashes,
    labels,
    validationHash,
    predictions,
    trueSums,
    steps,
    tupleHashes,
    traceLeaves,
    traceRoot: merkleRoot(traceLeaves, orderedPair),
    traceProof: (i) => merkleProof(traceLeaves, i, orderedPair),
  };
}

/** Moves for one dispute. `challenger` and `oracle` are signers. */
function player(game, round, challenger, oracle, id = 1) {
  const p = {
    open: (kind = 0, roundId = 1) =>
      game
        .connect(challenger)
        .initiateDispute(roundId, round.traceRoot, round.steps.length, kind, { value: MIN_BOND }),
    respond: () => game.connect(oracle).respondToDispute(id, { value: MIN_BOND }),
    // Always contests the left half, converging on step 0.
    bisectTrace: async () => {
      const txs = [];
      for (let hi = round.steps.length; hi > 1; hi = Math.floor(hi / 2)) {
        const mid = Math.floor(hi / 2);
        const tx = await game
          .connect(challenger)
          .bisectL1(id, mid, round.tupleHashes[mid], round.traceProof(mid), true);
        txs.push(tx);
      }
      return txs;
    },
    reveal: (step = round.steps[0], from = oracle) =>
      game
        .connect(from)
        .revealStep(id, step, round.predictions, round.inputHashes, round.labels, round.traceProof(0)),
    challengePoint: (point) =>
      game.connect(challenger).challengePoint(id, point, round.predictions, round.inputHashes, round.labels),
    commitSums: (sums) => game.connect(oracle).commitL2(id, sumRoot(sums), sumProof(sums, sums.length - 1)),
    // Walks to `target`: left when it is below the midpoint.
    bisectSums: async (sums, target) => {
      const txs = [];
      let lo = 0;
      let hi = sums.length;
      while (hi - lo > 1) {
        const mid = Math.floor((lo + hi) / 2);
        const left = target < mid;
        txs.push(await game.connect(challenger).bisectL2(id, mid, sums[mid - 1], sumProof(sums, mid - 1), left));
        if (left) hi = mid;
        else lo = mid;
      }
      return txs;
    },
    prove: (sums, tree, point, from = oracle) =>
      game
        .connect(from)
        .submitTreeProof(
          id,
          round.trees[tree],
          merkleProof(round.treeLeaves, tree),
          round.inputs[point],
          tree === 0 ? 0n : sums[tree - 1],
          tree === 0 ? [] : sumProof(sums, tree - 1),
          sums[tree],
          sumProof(sums, tree)
        ),
    /** open -> respond -> bisect -> reveal */
    async toReveal() {
      await p.open();
      await p.respond();
      await p.bisectTrace();
    },
  };
  return p;
}

module.exports = { MIN_BOND, buildRound, player, sumRoot, sumProof, auc };
