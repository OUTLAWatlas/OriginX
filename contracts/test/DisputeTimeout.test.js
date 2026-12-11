const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");
const { merkleRoot, merkleProof } = require("./helpers/merkle");

const abiCoder = ethers.AbiCoder.defaultAbiCoder();
const MIN_BOND = ethers.parseEther("0.01");
const ROUND_DURATION = 2 * 24 * 3600;

// Without a timeout path the deadline only blocks progress: an oracle certain
// to lose stops answering and both bonds are stranded forever. These tests are
// about walking away costing you the game.
describe("DisputeGame timeouts and treasury", function () {
  async function deploy() {
    const [operator, challenger, , treasury] = await ethers.getSigners();
    const oracle = operator;
    const modelRegistry = await (await ethers.getContractFactory("ModelRegistry")).deploy(operator.address);
    const disputeGame = await (
      await ethers.getContractFactory("DisputeGame")
    ).deploy(await modelRegistry.getAddress(), treasury.address);

    // initiateDispute requires the round's model to be committed, so that an
    // uncommitted round fails up front instead of stranding a dispute later.
    await modelRegistry
      .connect(operator)
      .commitModel(1, ethers.keccak256(ethers.toUtf8Bytes("model")), 2, 1);

    const tupleHashes = [0, 1, 2, 3].map((i) => ethers.keccak256(ethers.toUtf8Bytes(`tuple-${i}`)));
    const l1Leaves = tupleHashes.map((h, i) => ethers.keccak256(abiCoder.encode(["uint256", "bytes32"], [i, h])));
    const evalRoot = merkleRoot(l1Leaves);

    return { operator, challenger, oracle, treasury, modelRegistry, disputeGame, tupleHashes, l1Leaves, evalRoot };
  }

  it("refunds the challenger when the oracle never responds", async function () {
    const { challenger, treasury, disputeGame, evalRoot } = await deploy();
    await disputeGame.connect(challenger).initiateDispute(1, evalRoot, 4, 0, { value: MIN_BOND });

    await expect(disputeGame.resolveTimeout(1)).to.be.revertedWith("DisputeGame: not timed out yet");

    await time.increase(ROUND_DURATION + 1);
    const before = await ethers.provider.getBalance(challenger.address);
    // Settled by a third party, so the challenger's own gas does not muddy the figure.
    await expect(disputeGame.connect(treasury).resolveTimeout(1))
      .to.emit(disputeGame, "DisputeResolved")
      .withArgs(1, challenger.address, "oracle never responded");

    expect(await ethers.provider.getBalance(challenger.address)).to.equal(before + MIN_BOND);
    expect((await disputeGame.disputes(1)).state).to.equal(5n); // CHALLENGER_WINS
    // Nothing to slash: the oracle never bonded.
    expect(await disputeGame.treasuryBalance()).to.equal(0n);
  });

  it("gives the game to the oracle when the challenger abandons mid-bisection", async function () {
    const { challenger, oracle, treasury, disputeGame, evalRoot } = await deploy();
    await disputeGame.connect(challenger).initiateDispute(1, evalRoot, 4, 0, { value: MIN_BOND });
    await disputeGame.connect(oracle).respondToDispute(1, { value: MIN_BOND });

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
    const { challenger, oracle, disputeGame, tupleHashes, l1Leaves, evalRoot } = await deploy();
    await disputeGame.connect(challenger).initiateDispute(1, evalRoot, 4, 0, { value: MIN_BOND });
    await disputeGame.connect(oracle).respondToDispute(1, { value: MIN_BOND });
    await disputeGame.connect(challenger).bisectL1(1, 2, tupleHashes[2], merkleProof(l1Leaves, 2), true);
    await disputeGame.connect(challenger).bisectL1(1, 1, tupleHashes[1], merkleProof(l1Leaves, 1), true);

    // AWAITING_L2_COMMIT waits on the oracle, which stops answering.
    expect(await disputeGame.awaitedParty(1)).to.equal(oracle.address);

    await time.increase(ROUND_DURATION + 1);
    await expect(disputeGame.resolveTimeout(1))
      .to.emit(disputeGame, "DisputeResolved")
      .withArgs(1, challenger.address, "opponent abandoned the game");
  });

  it("refuses to resolve a dispute that already finished", async function () {
    const { challenger, disputeGame, evalRoot } = await deploy();
    await disputeGame.connect(challenger).initiateDispute(1, evalRoot, 4, 0, { value: MIN_BOND });
    await time.increase(ROUND_DURATION + 1);
    await disputeGame.resolveTimeout(1);

    await expect(disputeGame.resolveTimeout(1)).to.be.revertedWith("DisputeGame: already resolved");
  });

  it("refuses a dispute id that was never opened", async function () {
    const { disputeGame } = await deploy();
    await expect(disputeGame.resolveTimeout(99)).to.be.revertedWith("DisputeGame: no such dispute");
  });

  it("lets only the treasury sweep the slashed remainder", async function () {
    const { challenger, oracle, treasury, disputeGame, evalRoot } = await deploy();
    await disputeGame.connect(challenger).initiateDispute(1, evalRoot, 4, 0, { value: MIN_BOND });
    await disputeGame.connect(oracle).respondToDispute(1, { value: MIN_BOND });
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
    const { challenger, oracle, disputeGame, evalRoot } = await deploy();
    await disputeGame.connect(challenger).initiateDispute(1, evalRoot, 4, 0, { value: MIN_BOND });
    await disputeGame.connect(oracle).respondToDispute(1, { value: MIN_BOND });
    await time.increase(ROUND_DURATION + 1);
    await disputeGame.resolveTimeout(1);

    const d = await disputeGame.disputes(1);
    expect(d.challengerBond).to.equal(0n);
    expect(d.oracleBond).to.equal(0n);
  });
});
