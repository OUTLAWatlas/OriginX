const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");
const { MIN_BOND, setupRound, player } = require("./helpers/dispute");

const ROUND_DURATION = 2 * 24 * 3600;

// Without a timeout path the deadline only blocks progress: an oracle certain
// to lose stops answering and both bonds are stranded forever. These tests are
// about walking away costing you the game.
describe("DisputeGame timeouts and treasury", function () {
  async function deploy() {
    const treasury = (await ethers.getSigners())[10];
    const r = await setupRound({ treasury: treasury.address });
    return { ...r, oracle: r.operator, treasury, game: player(r) };
  }

  it("refunds the challenger when the oracle never responds", async function () {
    const { challenger, treasury, disputeGame, game } = await deploy();
    await game.open();

    await expect(disputeGame.resolveTimeout(1)).to.be.revertedWith("DisputeGame: not timed out yet");

    await time.increase(ROUND_DURATION + 1);
    const before = await ethers.provider.getBalance(challenger.address);
    // Settled by a third party, so the challenger's own gas does not muddy the figure.
    await expect(disputeGame.connect(treasury).resolveTimeout(1))
      .to.emit(disputeGame, "DisputeResolved")
      .withArgs(1, challenger.address, "oracle never responded");

    expect(await ethers.provider.getBalance(challenger.address)).to.equal(before + MIN_BOND);
    expect((await disputeGame.disputes(1)).state).to.equal(7n); // CHALLENGER_WINS
    // Nothing to slash: the oracle never bonded.
    expect(await disputeGame.treasuryBalance()).to.equal(0n);
  });

  it("gives the game to the oracle when the challenger abandons mid-bisection", async function () {
    const { challenger, oracle, treasury, disputeGame, game } = await deploy();
    await game.open();
    await game.respond();

    // L1_BISECTING waits on the challenger, who now walks away.
    expect(await disputeGame.awaitedParty(1)).to.equal(challenger.address);

    await time.increase(ROUND_DURATION + 1);
    const before = await ethers.provider.getBalance(oracle.address);
    // Settled by a third party, so the oracle's own gas does not muddy the figure.
    await expect(disputeGame.connect(treasury).resolveTimeout(1))
      .to.emit(disputeGame, "DisputeResolved")
      .withArgs(1, oracle.address, "opponent abandoned the game");

    // Winner keeps their bond and half the loser's; the rest goes to treasury.
    expect(await ethers.provider.getBalance(oracle.address)).to.equal(before + MIN_BOND + MIN_BOND / 2n);
    expect(await disputeGame.treasuryBalance()).to.equal(MIN_BOND - MIN_BOND / 2n);
  });

  it("gives the game to the challenger when the oracle abandons after converging", async function () {
    const { challenger, oracle, disputeGame, game } = await deploy();
    await game.toReveal(0);

    // AWAITING_STEP_REVEAL waits on the oracle, which stops answering.
    expect(await disputeGame.awaitedParty(1)).to.equal(oracle.address);

    await time.increase(ROUND_DURATION + 1);
    await expect(disputeGame.resolveTimeout(1))
      .to.emit(disputeGame, "DisputeResolved")
      .withArgs(1, challenger.address, "opponent abandoned the game");
  });

  it("refuses to resolve a dispute that already finished", async function () {
    const { disputeGame, game } = await deploy();
    await game.open();
    await time.increase(ROUND_DURATION + 1);
    await disputeGame.resolveTimeout(1);

    await expect(disputeGame.resolveTimeout(1)).to.be.revertedWith("DisputeGame: already resolved");
  });

  it("refuses a dispute id that was never opened", async function () {
    const { disputeGame } = await deploy();
    await expect(disputeGame.resolveTimeout(99)).to.be.revertedWith("DisputeGame: no such dispute");
  });

  it("lets only the treasury sweep the slashed remainder", async function () {
    const { challenger, treasury, disputeGame, game } = await deploy();
    await game.open();
    await game.respond();
    await time.increase(ROUND_DURATION + 1);
    await disputeGame.resolveTimeout(1);

    const slashed = await disputeGame.treasuryBalance();
    expect(slashed).to.be.greaterThan(0n);

    await expect(disputeGame.connect(challenger).withdrawTreasury(slashed)).to.be.revertedWith(
      "DisputeGame: not treasury"
    );
    await expect(disputeGame.connect(treasury).withdrawTreasury(slashed + 1n)).to.be.revertedWith(
      "DisputeGame: amount exceeds balance"
    );

    await expect(disputeGame.connect(treasury).withdrawTreasury(slashed))
      .to.emit(disputeGame, "TreasuryWithdrawn")
      .withArgs(treasury.address, slashed);
    expect(await disputeGame.treasuryBalance()).to.equal(0n);
  });

  it("does not let a resolved dispute pay its bonds out twice", async function () {
    const { disputeGame, game } = await deploy();
    await game.open();
    await game.respond();
    await time.increase(ROUND_DURATION + 1);
    await disputeGame.resolveTimeout(1);

    const d = await disputeGame.disputes(1);
    expect(d.challengerBond).to.equal(0n);
    expect(d.oracleBond).to.equal(0n);
  });
});
