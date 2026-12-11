const { expect } = require("chai");
const { ethers } = require("hardhat");
const { MIN_BOND, KIND, setupRound, player, permutation, auc } = require("./helpers/dispute");

const CHALLENGER_WINS = 7n;
const ORACLE_WINS = 8n;

describe("DisputeGame", function () {
  async function round(options) {
    const r = await setupRound(options);
    return { r, game: player(r), state: async () => (await r.disputeGame.disputes(1)).state };
  }

  it("oracle wins when score, predictions and trees all check out", async function () {
    const { r, game, state } = await round({ nTrees: 5 });
    await game.toReveal(1);
    await game.reveal(1);
    await game.challengePoint(3, 1);
    const sums = r.pointSums(1, 3);
    await game.commitSums(sums);
    await game.bisectSums(sums, 3);
    await expect(game.proveTree(sums, 3, 3, 1))
      .to.emit(r.disputeGame, "DisputeResolved")
      .withArgs(1, r.operator.address, "oracle traversal verified correct");
    expect(await state()).to.equal(ORACLE_WINS);
  });

  it("challenger wins at the reveal when the score does not follow from the predictions", async function () {
    const { r, game, state } = await round({ scoreLie: { step: 0, score: 900_000n } });
    await game.toReveal(0);
    await expect(game.reveal(0))
      .to.emit(r.disputeGame, "DisputeResolved")
      .withArgs(1, r.challenger.address, "score does not follow from the predictions");
    expect(await state()).to.equal(CHALLENGER_WINS);
  });

  // A prediction the model does not produce, with a score that matches it. The
  // oracle's running sums must end at the false value, so one step in them is
  // false wherever it chooses to hide it.
  for (const badTree of [0, 2, 4]) {
    it(`challenger wins when a prediction is false (hidden at tree ${badTree})`, async function () {
      const { r, game } = await round({ nTrees: 5, predictionLie: { step: 0, point: 3, value: -999_999n } });
      await game.toReveal(0);
      await game.reveal(0);
      await game.challengePoint(3, 0);

      const truth = r.pointSums(0, 3);
      const shift = -999_999n - truth[4];
      const lie = truth.map((s, i) => (i >= badTree ? s + shift : s));
      await game.commitSums(lie);
      await game.bisectSums(lie, badTree);
      await expect(game.proveTree(lie, badTree, 3, 0))
        .to.emit(r.disputeGame, "DisputeResolved")
        .withArgs(1, r.challenger.address, "oracle traversal contradicted on-chain");
    });
  }

  it("handles a single-tree model without a second bisection", async function () {
    const { r, game, state } = await round({ nTrees: 1 });
    await game.toReveal(0);
    await game.reveal(0);
    await game.challengePoint(0, 0);
    const sums = r.pointSums(0, 0);
    await game.commitSums(sums);
    await game.proveTree(sums, 0, 0, 0);
    expect(await state()).to.equal(ORACLE_WINS);
  });

  it("computes AUC with ties counting half, floored", async function () {
    expect(auc([1n, 1n, 0n], [1, 0, 0])).to.equal(750_000n);
  });

  describe("the committed seed", function () {
    it("derives the same permutation on-chain as off it", async function () {
      const harness = await (await ethers.getContractFactory("PermutationHarness")).deploy();
      const seed = ethers.id("a seed");
      for (const n of [1, 2, 3, 7, 12]) {
        for (const k of [0, 1, 5]) {
          const expected = permutation(seed, k, n);
          expect((await harness.shuffle(seed, k, n)).map(Number)).to.deep.equal(expected);
          for (const [position, contributor] of expected.entries()) {
            expect(await harness.at(seed, k, n, position)).to.equal(contributor);
            expect(await harness.positionOf(seed, k, n, contributor)).to.equal(position);
          }
        }
      }
    });

    it("refuses a step whose contributor the seed did not put there", async function () {
      // The trace commits these steps at the right indices; only the order the
      // coalitions were grown in is the oracle's own invention.
      const { game } = await round({ permutationLie: true });
      await game.toReveal(0);
      await expect(game.reveal(0)).to.be.revertedWith("DisputeGame: contributor does not match the committed seed");
    });

    it("refuses a trace that is not a whole number of permutations", async function () {
      const { r } = await round({});
      await expect(
        r.disputeGame
          .connect(r.challenger)
          .initiateDispute(r.roundId, r.traceRoot, 7, KIND.PROVIDER, 0, { value: MIN_BOND })
      ).to.be.revertedWith("DisputeGame: trace length is not a multiple of n");
    });
  });

  // The payout split is derived from these totals, so this is the dispute that
  // guards the number that actually moves money.
  describe("shares disputes", function () {
    /** A contributor whose total is worth disputing. */
    function subject(r) {
      const i = r.totals.findIndex((t) => t > 0n);
      if (i < 0) throw new Error("no contributor earned anything in this round");
      return i;
    }

    it("oracle wins when the total follows from the trace", async function () {
      const { r, game, state } = await round({ kRounds: 4 });
      const i = subject(r);
      await game.open(KIND.SHARES, i);
      await game.respond();
      const sums = r.cumulative(i);
      await game.commitSums(sums);
      await game.bisectSums(sums, 2);
      await expect(game.proveMarginal(i, 2, sums))
        .to.emit(r.disputeGame, "DisputeResolved")
        .withArgs(1, r.operator.address, "marginal matches the committed trace");
      expect(await state()).to.equal(ORACLE_WINS);
    });

    it("challenger wins when a committed total is inflated", async function () {
      const { r, game, state } = await round({ kRounds: 4, totalsLie: { contributor: 0, delta: 250_000n } });
      await game.open(KIND.SHARES, 0);
      await game.respond();
      // The lie has to surface somewhere. Committing it at the end puts it in
      // the last permutation, which is where the bisection then lands.
      const sums = r.cumulative(0);
      await game.commitSums(sums);
      await game.bisectSums(sums, r.kRounds - 1);
      await expect(game.proveMarginal(0, r.kRounds - 1, sums))
        .to.emit(r.disputeGame, "DisputeResolved")
        .withArgs(1, r.challenger.address, "marginal contradicted by the committed trace");
      expect(await state()).to.equal(CHALLENGER_WINS);
    });

    it("does not let the oracle commit sums that miss the total it posted", async function () {
      const { r, game } = await round({ kRounds: 4, totalsLie: { contributor: 0, delta: 250_000n } });
      await game.open(KIND.SHARES, 0);
      await game.respond();
      // The honest run of marginals, which is exactly what it may not commit.
      await expect(game.commitSums(r.cumulative(0, false))).to.be.revertedWith(
        "DisputeGame: invalid partial sum proof"
      );
    });

    it("ends in proveMarginal, not a tree proof", async function () {
      const { r, game } = await round({ kRounds: 2 });
      const i = subject(r);
      await game.open(KIND.SHARES, i);
      await game.respond();
      const sums = r.cumulative(i);
      await game.commitSums(sums);
      await game.bisectSums(sums, 1);
      await expect(game.proveTree(sums, 0, 0, 0)).to.be.revertedWith(
        "DisputeGame: shares disputes end in proveMarginal"
      );
    });

    it("refuses a subject outside the round, or a round with no totals", async function () {
      const { r, game } = await round({});
      await expect(game.open(KIND.SHARES, r.n)).to.be.revertedWith("DisputeGame: no such contributor");

      const bare = await setupRound({ commitTotals: false });
      await expect(player(bare).open(KIND.SHARES, 0)).to.be.revertedWith(
        "DisputeGame: round has no committed marginal totals"
      );
    });
  });

  describe("attacks", function () {
    it("lets nobody but the operator answer a dispute", async function () {
      const { r, game } = await round({});
      await game.open();
      for (const impostor of [r.challenger, r.contributorSigners[0]]) {
        await expect(r.disputeGame.connect(impostor).respondToDispute(1, { value: MIN_BOND })).to.be.revertedWith(
          "DisputeGame: only the operator can respond"
        );
      }
    });

    it("does not let the oracle steer the bisection", async function () {
      const { r, game } = await round({});
      await game.open();
      await game.respond();
      await expect(r.disputeGame.connect(r.operator).bisectL1(1, 2, ethers.ZeroHash, [], true)).to.be.revertedWith(
        "DisputeGame: only challenger"
      );
    });

    it("does not let the oracle reveal a different step than the one isolated", async function () {
      const { game } = await round({});
      await game.toReveal(0);
      await expect(game.reveal(1)).to.be.revertedWith("DisputeGame: invalid trace proof");
    });

    it("does not let the oracle score against a different validation set", async function () {
      const { r, game } = await round({});
      await game.toReveal(0);
      const flipped = ethers.hexlify(ethers.getBytes(r.labelBytes).map((b) => 1 - b));
      await expect(
        r.disputeGame.revealStep(1, r.steps[0], r.stepPredictions[0], r.inputHashes, flipped, r.traceProof(0))
      ).to.be.revertedWith("DisputeGame: wrong validation set");
    });

    it("does not let the challenger submit the terminal proof", async function () {
      const { r, game } = await round({});
      await game.toReveal(0);
      await game.reveal(0);
      await game.challengePoint(0, 0);
      const sums = r.pointSums(0, 0);
      await game.commitSums(sums);
      await game.bisectSums(sums, 1);
      await expect(game.proveTree(sums, 1, 0, 0, r.challenger)).to.be.revertedWith("DisputeGame: only oracle");
    });

    it("does not let the oracle prove different sums from the ones it committed", async function () {
      const { r, game } = await round({});
      await game.toReveal(0);
      await game.reveal(0);
      await game.challengePoint(0, 0);
      const sums = r.pointSums(0, 0);
      await game.commitSums(sums);
      await game.bisectSums(sums, 1);
      await expect(game.proveTree([sums[0] + 1n, sums[1]], 1, 0, 0)).to.be.revertedWith(
        "DisputeGame: invalid partial sum proof"
      );
    });

    it("refuses a dispute on a round with no validation set", async function () {
      const { r } = await round({});
      await expect(
        r.disputeGame.connect(r.challenger).initiateDispute(99, r.traceRoot, 6, KIND.PROVIDER, 0, { value: MIN_BOND })
      ).to.be.revertedWith("DisputeGame: round has no validation set");
    });
  });
});
