const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");
const { buildRound, player } = require("./helpers/dispute");

const PURCHASE_HOLD = 2 * 24 * 3600;

describe("ModelMarketplace", function () {
  const MIN_BOND = ethers.parseEther("0.01");
  const ROUND_ID = 1;
  // The round's evaluation trace, shared: the root posted with the split has to
  // be the same tree a dispute bisects, or no honest dispute could ever match.
  // It claims a score its predictions do not give, so a dispute that gets as
  // far as the reveal catches it.
  const ROUND = buildRound({ score: 123n });
  const ROUND_TRACE_ROOT = ROUND.traceRoot;

  async function deploy() {
    const [operator, alice, bob, buyer] = await ethers.getSigners();

    const token = await (await ethers.getContractFactory("TestToken")).deploy(ethers.parseEther("1000"));
    const modelRegistry = await (await ethers.getContractFactory("ModelRegistry")).deploy(operator.address);
    const disputeGame = await (
      await ethers.getContractFactory("DisputeGame")
    ).deploy(await modelRegistry.getAddress(), operator.address);
    const marketplace = await (
      await ethers.getContractFactory("ModelMarketplace")
    ).deploy(await token.getAddress(), await disputeGame.getAddress(), operator.address);

    await token.connect(operator).transfer(buyer.address, ethers.parseEther("100"));
    await token.connect(buyer).approve(await marketplace.getAddress(), ethers.parseEther("100"));

    return { operator, alice, bob, buyer, token, modelRegistry, disputeGame, marketplace };
  }

  const CHALLENGE_WINDOW = 2 * 24 * 3600;

  async function publish(marketplace, operator) {
    await marketplace.connect(operator).proposeResult(ROUND_ID, ROUND_TRACE_ROOT);
    await time.increase(CHALLENGE_WINDOW + 1);
  }

  async function postShares(marketplace, operator, alice, bob, aliceBps = 6000, bobBps = 4000) {
    if (!(await marketplace.roundLocked(ROUND_ID))) await publish(marketplace, operator);
    await marketplace
      .connect(operator)
      .postShares(ROUND_ID, [alice.address, bob.address], [aliceBps, bobBps], ROUND_TRACE_ROOT);
  }

  it("locks a round's split once and rejects a second post", async function () {
    const { operator, alice, bob, marketplace } = await deploy();
    await postShares(marketplace, operator, alice, bob);

    expect(await marketplace.shareBps(ROUND_ID, alice.address)).to.equal(6000n);
    expect(await marketplace.roundLocked(ROUND_ID)).to.equal(true);

    await expect(postShares(marketplace, operator, alice, bob)).to.be.revertedWith("ModelMarketplace: already locked");
  });

  describe("challenge window", function () {
    const post = (m, operator, alice) =>
      m.connect(operator).postShares(ROUND_ID, [alice.address], [10000], ROUND_TRACE_ROOT);

    it("refuses to lock a result that was never proposed, or too early", async function () {
      const { operator, alice, marketplace } = await deploy();
      await expect(post(marketplace, operator, alice)).to.be.revertedWith("ModelMarketplace: result was not proposed");

      await marketplace.connect(operator).proposeResult(ROUND_ID, ROUND_TRACE_ROOT);
      await expect(post(marketplace, operator, alice)).to.be.revertedWith(
        "ModelMarketplace: challenge window still open"
      );

      await time.increase(CHALLENGE_WINDOW + 1);
      await post(marketplace, operator, alice);
    });

    it("refuses to lock while a provider dispute is open, and after the oracle loses it", async function () {
      const { operator, alice, buyer, modelRegistry, disputeGame, marketplace } = await deploy();
      await modelRegistry.connect(operator).commitValidationSet(ROUND_ID, ROUND.validationHash);
      await marketplace.connect(operator).proposeResult(ROUND_ID, ROUND_TRACE_ROOT);
      await disputeGame.connect(buyer).initiateDispute(ROUND_ID, ROUND_TRACE_ROOT, 4, 0, { value: MIN_BOND });
      await time.increase(CHALLENGE_WINDOW + 1);

      await expect(post(marketplace, operator, alice)).to.be.revertedWith("ModelMarketplace: result is disputed");
      await disputeGame.resolveTimeout(1); // oracle never answered: challenger wins
      await expect(post(marketplace, operator, alice)).to.be.revertedWith("ModelMarketplace: result is disputed");
    });

    it("locks once the oracle has won the dispute", async function () {
      const { operator, alice, buyer, modelRegistry, disputeGame, marketplace } = await deploy();
      await modelRegistry.connect(operator).commitValidationSet(ROUND_ID, ROUND.validationHash);
      await marketplace.connect(operator).proposeResult(ROUND_ID, ROUND_TRACE_ROOT);
      await disputeGame.connect(buyer).initiateDispute(ROUND_ID, ROUND_TRACE_ROOT, 4, 0, { value: MIN_BOND });
      await disputeGame.connect(operator).respondToDispute(1, { value: MIN_BOND });
      await time.increase(CHALLENGE_WINDOW + 1);
      await disputeGame.resolveTimeout(1); // challenger walked away: oracle wins

      await post(marketplace, operator, alice);
    });
  });

  it("rejects shares that don't sum to 10000 bps", async function () {
    const { operator, alice, bob, marketplace } = await deploy();
    await publish(marketplace, operator);
    await expect(
      marketplace.connect(operator).postShares(ROUND_ID, [alice.address, bob.address], [6000, 3000], ROUND_TRACE_ROOT)
    ).to.be.revertedWith("ModelMarketplace: shares must sum to 10000 bps");
  });

  it("rejects purchases against a round that hasn't locked yet", async function () {
    const { buyer, marketplace } = await deploy();
    await expect(marketplace.connect(buyer).purchaseAccess(ROUND_ID, ethers.parseEther("10"))).to.be.revertedWith(
      "ModelMarketplace: round not locked yet"
    );
  });

  it("releases a purchase after the hold expires, split by locked shares", async function () {
    const { operator, alice, bob, buyer, token, marketplace } = await deploy();
    await postShares(marketplace, operator, alice, bob);

    const amount = ethers.parseEther("10");
    await marketplace.connect(buyer).purchaseAccess(ROUND_ID, amount);

    await expect(marketplace.settlePurchase(1)).to.be.revertedWith("ModelMarketplace: still on hold");

    await time.increase(PURCHASE_HOLD + 1);
    await expect(marketplace.settlePurchase(1)).to.emit(marketplace, "PurchaseReleased").withArgs(1);

    expect(await marketplace.claimable(alice.address)).to.equal((amount * 6000n) / 10000n);
    expect(await marketplace.claimable(bob.address)).to.equal((amount * 4000n) / 10000n);

    await expect(marketplace.connect(alice).claim())
      .to.emit(marketplace, "Claimed")
      .withArgs(alice.address, (amount * 6000n) / 10000n);
    expect(await token.balanceOf(alice.address)).to.equal((amount * 6000n) / 10000n);
  });

  it("accrues across multiple purchases instead of requiring one fixed pool", async function () {
    const { operator, alice, bob, buyer, marketplace } = await deploy();
    await postShares(marketplace, operator, alice, bob);

    await marketplace.connect(buyer).purchaseAccess(ROUND_ID, ethers.parseEther("10"));
    await time.increase(PURCHASE_HOLD + 1);
    await marketplace.settlePurchase(1);

    await marketplace.connect(buyer).purchaseAccess(ROUND_ID, ethers.parseEther("5"));
    await time.increase(PURCHASE_HOLD + 1);
    await marketplace.settlePurchase(2);

    // Two buyers, same round, same locked split -- both purchases pool into it.
    expect(await marketplace.claimable(alice.address)).to.equal(ethers.parseEther("9")); // 60% of 15
  });

  describe("buyer disputes", function () {
    // With `oracleWins` the buyer stops after the oracle answers, and loses by
    // timeout later. Otherwise the reveal exposes the false score at once.
    async function openDispute(
      { disputeGame, modelRegistry, operator, buyer },
      disputeKind,
      { oracleWins = false, round = ROUND } = {},
    ) {
      await modelRegistry.connect(operator).commitValidationSet(ROUND_ID, round.validationHash);

      const game = player(disputeGame, round, buyer, operator);
      await game.open(disputeKind);
      await game.respond();
      if (!oracleWins) {
        await game.bisectTrace();
        await game.reveal();
      }
      return 1;
    }

    it("refunds the buyer when their dispute wins", async function () {
      const { operator, alice, bob, buyer, token, disputeGame, modelRegistry, marketplace } = await deploy();
      await postShares(marketplace, operator, alice, bob);

      const amount = ethers.parseEther("10");
      await marketplace.connect(buyer).purchaseAccess(ROUND_ID, amount);
      const balanceBefore = await token.balanceOf(buyer.address);

      // DisputeKind.BUYER = 1.
      const disputeId = await openDispute({ disputeGame, modelRegistry, operator, buyer }, 1);

      await marketplace.connect(buyer).flagPurchaseDispute(1, disputeId);
      await expect(marketplace.settlePurchase(1))
        .to.emit(marketplace, "PurchaseRefunded")
        .withArgs(1);

      expect(await token.balanceOf(buyer.address)).to.equal(balanceBefore + amount);
      expect(await marketplace.claimable(alice.address)).to.equal(0n);
    });

    it("refuses to refund a purchase using a dispute about a different round", async function () {
      // The exploit this closes: buy round 1, win a dispute about some other
      // round, have this purchase refunded, and keep the access for nothing.
      const { operator, alice, bob, buyer, disputeGame, modelRegistry, marketplace } = await deploy();
      await postShares(marketplace, operator, alice, bob);
      await marketplace.connect(buyer).purchaseAccess(ROUND_ID, ethers.parseEther("10"));

      const disputeId = await openDispute({ disputeGame, modelRegistry, operator, buyer }, 1, {
        round: buildRound({ score: 123n, salt: 100 }), // a different round's trace
      });

      await expect(marketplace.connect(buyer).flagPurchaseDispute(1, disputeId)).to.be.revertedWith(
        "ModelMarketplace: dispute is about a different round"
      );
    });

    it("refuses to refund a purchase using a provider dispute", async function () {
      const { operator, alice, bob, buyer, disputeGame, modelRegistry, marketplace } = await deploy();
      await postShares(marketplace, operator, alice, bob);
      await marketplace.connect(buyer).purchaseAccess(ROUND_ID, ethers.parseEther("10"));

      // Right round, right winner, wrong kind: a provider dispute is about an
      // undervalued contributor, and must not buy anyone a refund.
      const disputeId = await openDispute({ disputeGame, modelRegistry, operator, buyer }, 0);

      await expect(marketplace.connect(buyer).flagPurchaseDispute(1, disputeId)).to.be.revertedWith(
        "ModelMarketplace: not a buyer dispute"
      );
    });

    it("rejects a split posted without the round's trace root", async function () {
      const { operator, alice, bob, marketplace } = await deploy();
      await expect(
        marketplace.connect(operator).postShares(ROUND_ID, [alice.address, bob.address], [6000, 4000], ethers.ZeroHash)
      ).to.be.revertedWith("ModelMarketplace: missing evaluation trace root");
    });

    it("releases to contributors when the buyer's dispute loses", async function () {
      const { operator, alice, bob, buyer, disputeGame, modelRegistry, marketplace } = await deploy();
      await postShares(marketplace, operator, alice, bob);

      const amount = ethers.parseEther("10");
      await marketplace.connect(buyer).purchaseAccess(ROUND_ID, amount);

      const disputeId = await openDispute({ disputeGame, modelRegistry, operator, buyer }, 1, { oracleWins: true });

      await marketplace.connect(buyer).flagPurchaseDispute(1, disputeId);
      await time.increase(PURCHASE_HOLD + 1);
      await disputeGame.resolveTimeout(disputeId); // the buyer walked away
      await expect(marketplace.settlePurchase(1)).to.emit(marketplace, "PurchaseReleased").withArgs(1);

      expect(await marketplace.claimable(alice.address)).to.equal((amount * 6000n) / 10000n);
    });
  });
});
