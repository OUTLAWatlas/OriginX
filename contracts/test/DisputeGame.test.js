const { expect } = require("chai");
const { ethers } = require("hardhat");
const { MIN_BOND, buildRound, player, sumRoot, sumProof, auc } = require("./helpers/dispute");

const CHALLENGER_WINS = 7n;
const ORACLE_WINS = 8n;

async function deploy(options) {
  const [operator, challenger, stranger] = await ethers.getSigners();
  const modelRegistry = await (await ethers.getContractFactory("ModelRegistry")).deploy(operator.address);
  const disputeGame = await (
    await ethers.getContractFactory("DisputeGame")
  ).deploy(await modelRegistry.getAddress(), operator.address);

  const round = buildRound(options);
  await modelRegistry.commitValidationSet(1, round.validationHash);
  const game = player(disputeGame, round, challenger, operator);
  const state = async () => (await disputeGame.disputes(1)).state;
  return { operator, challenger, stranger, modelRegistry, disputeGame, round, game, state };
}

describe("DisputeGame", function () {
  it("oracle wins when score, predictions and trees all check out", async function () {
    const { round, game, state, disputeGame } = await deploy({ nTrees: 5 });
    await game.toReveal();
    await game.reveal();
    await game.challengePoint(1);
    const sums = round.trueSums[1];
    await game.commitSums(sums);
    await game.bisectSums(sums, 3);
    await expect(game.prove(sums, 3, 1))
      .to.emit(disputeGame, "DisputeResolved")
      .withArgs(1, (await ethers.getSigners())[0].address, "oracle traversal verified correct");
    expect(await state()).to.equal(ORACLE_WINS);
  });

  it("challenger wins at the reveal when the score does not follow from the predictions", async function () {
    const { challenger, game, state, disputeGame } = await deploy({ score: 900_000n });
    await game.toReveal();
    await expect(game.reveal())
      .to.emit(disputeGame, "DisputeResolved")
      .withArgs(1, challenger.address, "score does not follow from the predictions");
    expect(await state()).to.equal(CHALLENGER_WINS);
  });

  // A prediction the model does not produce, with a score that matches it. The
  // oracle's running sum must end at the false value, so one step in it is false.
  for (const badTree of [0, 2, 4]) {
    it(`challenger wins when a prediction is false (error hidden at tree ${badTree})`, async function () {
      const { round, challenger, game, disputeGame } = await deploy({
        nTrees: 5,
        lieAbout: { point: 1, value: -999_999n },
      });
      await game.toReveal();
      await game.reveal();
      await game.challengePoint(1);

      const truth = round.trueSums[1];
      const shift = -999_999n - truth[4];
      const lie = truth.map((s, i) => (i >= badTree ? s + shift : s));
      await game.commitSums(lie);
      await game.bisectSums(lie, badTree);
      await expect(game.prove(lie, badTree, 1))
        .to.emit(disputeGame, "DisputeResolved")
        .withArgs(1, challenger.address, "oracle traversal contradicted on-chain");
    });
  }

  it("handles a single-tree model without a second bisection", async function () {
    const { round, game, state } = await deploy({ nTrees: 1 });
    await game.toReveal();
    await game.reveal();
    await game.challengePoint(0);
    await game.commitSums(round.trueSums[0]);
    await game.prove(round.trueSums[0], 0, 0);
    expect(await state()).to.equal(ORACLE_WINS);
  });

  it("computes AUC with ties counting half, floored", async function () {
    expect(auc([1n, 1n, 0n], [1, 0, 0])).to.equal(750_000n);
  });

  describe("attacks", function () {
    it("lets nobody but the operator answer a dispute", async function () {
      const { challenger, stranger, disputeGame, game } = await deploy();
      await game.open(1);
      for (const impostor of [challenger, stranger]) {
        await expect(disputeGame.connect(impostor).respondToDispute(1, { value: MIN_BOND })).to.be.revertedWith(
          "DisputeGame: only the operator can respond"
        );
      }
    });

    it("does not let the oracle steer the bisection", async function () {
      const { operator, disputeGame, game } = await deploy();
      await game.open();
      await game.respond();
      await expect(disputeGame.connect(operator).bisectL1(1, 2, ethers.ZeroHash, [], true)).to.be.revertedWith(
        "DisputeGame: only challenger"
      );
    });

    it("does not let the oracle reveal a different step than the one isolated", async function () {
      const { round, game } = await deploy();
      await game.toReveal();
      await expect(game.reveal(round.steps[1])).to.be.revertedWith("DisputeGame: invalid trace proof");
    });

    it("does not let the oracle score against a different validation set", async function () {
      const { round, game, disputeGame } = await deploy();
      await game.toReveal();
      const flipped = ethers.hexlify(ethers.getBytes(round.labels).map((b) => 1 - b));
      await expect(
        disputeGame.revealStep(1, round.steps[0], round.predictions, round.inputHashes, flipped, round.traceProof(0))
      ).to.be.revertedWith("DisputeGame: wrong validation set");
    });

    it("does not let the oracle commit sums that miss its own prediction", async function () {
      const { round, game, disputeGame } = await deploy({ lieAbout: { point: 1, value: -999_999n } });
      await game.toReveal();
      await game.reveal();
      await game.challengePoint(1);
      const truth = round.trueSums[1];
      await expect(disputeGame.commitL2(1, sumRoot(truth), sumProof(truth, 1))).to.be.revertedWith(
        "DisputeGame: invalid partial sum proof"
      );
    });

    it("does not let the challenger submit the terminal proof", async function () {
      const { round, challenger, game } = await deploy();
      await game.toReveal();
      await game.reveal();
      await game.challengePoint(1);
      const sums = round.trueSums[1];
      await game.commitSums(sums);
      await game.bisectSums(sums, 1);
      await expect(game.prove(sums, 1, 1, challenger)).to.be.revertedWith("DisputeGame: only oracle");
    });

    it("does not let the oracle prove different sums from the ones it committed", async function () {
      const { round, game } = await deploy();
      await game.toReveal();
      await game.reveal();
      await game.challengePoint(1);
      const sums = round.trueSums[1];
      await game.commitSums(sums);
      await game.bisectSums(sums, 1);
      await expect(game.prove([sums[0] + 1n, sums[1]], 1, 1)).to.be.revertedWith(
        "DisputeGame: invalid partial sum proof"
      );
    });

    it("refuses a dispute on a round with no validation set", async function () {
      const { challenger, disputeGame, round } = await deploy();
      await expect(
        disputeGame.connect(challenger).initiateDispute(2, round.traceRoot, 4, 0, { value: MIN_BOND })
      ).to.be.revertedWith("DisputeGame: round has no validation set");
    });
  });
});
