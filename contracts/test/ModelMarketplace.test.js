const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");
const { MIN_BOND, KIND, setupRound, player } = require("./helpers/dispute");

const PURCHASE_HOLD = 2 * 24 * 3600;
const CHALLENGE_WINDOW = 2 * 24 * 3600;
const TOTAL_BPS = 10_000n;

describe("ModelMarketplace", function () {
  /**
   * A round plus a marketplace pointed at the same registries. The split is
   * derived from the round's committed totals, so the operator never names it.
   */
  async function deploy(options = {}) {
    const r = await setupRound(options);
    const buyer = (await ethers.getSigners())[2];

    const token = await (await ethers.getContractFactory("TestToken")).deploy(ethers.parseEther("1000"));
    const marketplace = await (
      await ethers.getContractFactory("ModelMarketplace")
    ).deploy(
      await token.getAddress(),
      await r.disputeGame.getAddress(),
      await r.modelRegistry.getAddress(),
      await r.contributorRegistry.getAddress(),
      r.operator.address
    );

    await token.connect(r.operator).transfer(buyer.address, ethers.parseEther("100"));
    await token.connect(buyer).approve(await marketplace.getAddress(), ethers.parseEther("100"));

    const publish = async () => {
      await marketplace.connect(r.operator).proposeResult(r.roundId, r.traceRoot);
      await time.increase(CHALLENGE_WINDOW + 1);
    };
    const lock = async () => {
      await publish();
      await marketplace.connect(r.operator).postShares(r.roundId, r.traceRoot);
    };

    return { ...r, buyer, token, marketplace, publish, lock };
  }

  it("derives the split from the committed totals and locks it once", async function () {
    const { roundId, traceRoot, marketplace, operator, lock } = await deploy();

    const [who, bps] = await marketplace.derivedShares(roundId);
    expect(bps.reduce((a, b) => a + b, 0n)).to.equal(TOTAL_BPS);

    await lock();
    expect(await marketplace.roundLocked(roundId)).to.equal(true);
    for (const [i, address] of who.entries()) {
      expect(await marketplace.shareBps(roundId, address)).to.equal(bps[i]);
    }

    await expect(marketplace.connect(operator).postShares(roundId, traceRoot)).to.be.revertedWith(
      "ModelMarketplace: already locked"
    );
  });

  it("gives leftover bps to the largest remainders and drops non-positive totals", async function () {
    const even = await deploy({ overrideTotals: [1, 1, 1] });
    const [, evenBps] = await even.marketplace.derivedShares(even.roundId);
    // 10000 does not divide by three: the odd basis point goes to the first.
    expect(evenBps.map(Number)).to.deep.equal([3334, 3333, 3333]);

    const skewed = await deploy({ overrideTotals: [-5, 3, 1] });
    const [who, bps] = await skewed.marketplace.derivedShares(skewed.roundId);
    // A contributor who made the model worse is owed nothing and leaves the
    // payout loop, but cannot claw value from the rest.
    expect(who).to.deep.equal(skewed.contributorSigners.slice(1, 3).map((s) => s.address));
    expect(bps.map(Number)).to.deep.equal([7500, 2500]);
  });

  it("refuses to post a split for a round with no committed totals", async function () {
    const { roundId, traceRoot, marketplace, operator, publish } = await deploy({ commitTotals: false });
    await publish();
    await expect(marketplace.connect(operator).postShares(roundId, traceRoot)).to.be.revertedWith(
      "ModelMarketplace: round has no committed totals"
    );
  });

  describe("challenge window", function () {
    it("refuses to lock a result that was never proposed, or too early", async function () {
      const { roundId, traceRoot, marketplace, operator } = await deploy();
      const post = () => marketplace.connect(operator).postShares(roundId, traceRoot);

      await expect(post()).to.be.revertedWith("ModelMarketplace: result was not proposed");

      await marketplace.connect(operator).proposeResult(roundId, traceRoot);
      await expect(post()).to.be.revertedWith("ModelMarketplace: challenge window still open");

      await time.increase(CHALLENGE_WINDOW + 1);
      await post();
    });

    it("refuses to lock while a provider dispute is open, and after the oracle loses it", async function () {
      const r = await deploy();
      const post = () => r.marketplace.connect(r.operator).postShares(r.roundId, r.traceRoot);
      await r.marketplace.connect(r.operator).proposeResult(r.roundId, r.traceRoot);
      await player(r).open();
      await time.increase(CHALLENGE_WINDOW + 1);

      await expect(post()).to.be.revertedWith("ModelMarketplace: result is disputed");
      await r.disputeGame.resolveTimeout(1); // oracle never answered: challenger wins
      await expect(post()).to.be.revertedWith("ModelMarketplace: result is disputed");
    });

    it("locks once the oracle has won the dispute", async function () {
      const r = await deploy();
      await r.marketplace.connect(r.operator).proposeResult(r.roundId, r.traceRoot);
      const game = player(r);
      await game.open();
      await game.respond();
      await time.increase(CHALLENGE_WINDOW + 1);
      await r.disputeGame.resolveTimeout(1); // challenger walked away: oracle wins

      await r.marketplace.connect(r.operator).postShares(r.roundId, r.traceRoot);
    });
  });

  it("rejects purchases against a round that hasn't locked yet", async function () {
    const { roundId, buyer, marketplace } = await deploy();
    await expect(marketplace.connect(buyer).purchaseAccess(roundId, ethers.parseEther("10"))).to.be.revertedWith(
      "ModelMarketplace: round not locked yet"
    );
  });

  it("releases a purchase after the hold expires, split by the derived shares", async function () {
    const { roundId, buyer, token, marketplace, lock } = await deploy();
    await lock();
    const [who, bps] = await marketplace.derivedShares(roundId);

    const amount = ethers.parseEther("10");
    await marketplace.connect(buyer).purchaseAccess(roundId, amount);

    await expect(marketplace.settlePurchase(1)).to.be.revertedWith("ModelMarketplace: still on hold");

    await time.increase(PURCHASE_HOLD + 1);
    await expect(marketplace.settlePurchase(1)).to.emit(marketplace, "PurchaseReleased").withArgs(1);

    const owed = (amount * bps[0]) / TOTAL_BPS;
    expect(await marketplace.claimable(who[0])).to.equal(owed);

    const first = await ethers.getSigner(who[0]);
    await expect(marketplace.connect(first).claim()).to.emit(marketplace, "Claimed").withArgs(who[0], owed);
    expect(await token.balanceOf(who[0])).to.equal(owed);
  });

  it("accrues across multiple purchases instead of requiring one fixed pool", async function () {
    const { roundId, buyer, marketplace, lock } = await deploy();
    await lock();
    const [who, bps] = await marketplace.derivedShares(roundId);

    await marketplace.connect(buyer).purchaseAccess(roundId, ethers.parseEther("10"));
    await time.increase(PURCHASE_HOLD + 1);
    await marketplace.settlePurchase(1);

    await marketplace.connect(buyer).purchaseAccess(roundId, ethers.parseEther("5"));
    await time.increase(PURCHASE_HOLD + 1);
    await marketplace.settlePurchase(2);

    // Two buyers, same round, same locked split -- both purchases pool into it.
    expect(await marketplace.claimable(who[0])).to.equal((ethers.parseEther("15") * bps[0]) / TOTAL_BPS);
  });

  describe("buyer disputes", function () {
    /**
     * With `oracleWins` the buyer stops after the oracle answers and loses by
     * timeout. Otherwise the reveal exposes the round's false score at once.
     */
    async function openDispute(r, kind, { oracleWins = false, round = r } = {}) {
      const game = player(round, { challenger: r.buyer });
      await game.open(kind);
      await game.respond();
      if (!oracleWins) {
        await game.bisectTrace(0);
        await game.reveal(0);
      }
      return 1;
    }

    it("refunds the buyer when their dispute wins", async function () {
      // A round whose posted score does not follow from its own predictions.
      const r = await deploy({ scoreLie: { step: 0, score: 123n } });
      await r.lock();

      const amount = ethers.parseEther("10");
      await r.marketplace.connect(r.buyer).purchaseAccess(r.roundId, amount);
      const balanceBefore = await r.token.balanceOf(r.buyer.address);
      const [who] = await r.marketplace.derivedShares(r.roundId);

      const disputeId = await openDispute(r, KIND.BUYER);

      await r.marketplace.connect(r.buyer).flagPurchaseDispute(1, disputeId);
      await expect(r.marketplace.settlePurchase(1)).to.emit(r.marketplace, "PurchaseRefunded").withArgs(1);

      expect(await r.token.balanceOf(r.buyer.address)).to.equal(balanceBefore + amount);
      expect(await r.marketplace.claimable(who[0])).to.equal(0);
    });

    it("refuses to refund a purchase using a dispute about a different round", async function () {
      // The exploit this closes: buy round 1, win a dispute about some other
      // round, have this purchase refunded, and keep the access for nothing.
      const r = await deploy({ scoreLie: { step: 0, score: 123n } });
      await r.lock();
      await r.marketplace.connect(r.buyer).purchaseAccess(r.roundId, ethers.parseEther("10"));

      const other = await setupRound({ roundId: 2, scoreLie: { step: 0, score: 123n } });
      const disputeId = await openDispute(r, KIND.BUYER, { round: other });

      await expect(r.marketplace.connect(r.buyer).flagPurchaseDispute(1, disputeId)).to.be.revertedWith(
        "ModelMarketplace: dispute is about a different round"
      );
    });

    it("refuses to refund a purchase using a provider dispute", async function () {
      const r = await deploy({ scoreLie: { step: 0, score: 123n } });
      await r.lock();
      await r.marketplace.connect(r.buyer).purchaseAccess(r.roundId, ethers.parseEther("10"));

      // Right round, right winner, wrong kind: a provider dispute is about an
      // undervalued contributor, and must not buy anyone a refund.
      const disputeId = await openDispute(r, KIND.PROVIDER);

      await expect(r.marketplace.connect(r.buyer).flagPurchaseDispute(1, disputeId)).to.be.revertedWith(
        "ModelMarketplace: not a buyer dispute"
      );
    });

    it("releases to contributors when the buyer's dispute loses", async function () {
      const r = await deploy();
      await r.lock();
      const [who, bps] = await r.marketplace.derivedShares(r.roundId);

      const amount = ethers.parseEther("10");
      await r.marketplace.connect(r.buyer).purchaseAccess(r.roundId, amount);

      const disputeId = await openDispute(r, KIND.BUYER, { oracleWins: true });
      await r.marketplace.connect(r.buyer).flagPurchaseDispute(1, disputeId);
      await time.increase(PURCHASE_HOLD + 1);
      await r.disputeGame.resolveTimeout(disputeId); // the buyer walked away

      await expect(r.marketplace.settlePurchase(1)).to.emit(r.marketplace, "PurchaseReleased").withArgs(1);
      expect(await r.marketplace.claimable(who[0])).to.equal((amount * bps[0]) / TOTAL_BPS);
    });

    it("rejects a split posted without the round's trace root", async function () {
      const { roundId, marketplace, operator } = await deploy();
      await expect(marketplace.connect(operator).postShares(roundId, ethers.ZeroHash)).to.be.revertedWith(
        "ModelMarketplace: missing evaluation trace root"
      );
    });
  });
});
