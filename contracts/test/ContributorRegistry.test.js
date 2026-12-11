const { expect } = require("chai");
const { ethers, network } = require("hardhat");

describe("ContributorRegistry", function () {
  const MIN_STAKE = ethers.parseEther("0.01");
  const datasetHash = ethers.keccak256(ethers.toUtf8Bytes("dataset-0"));
  const ROUND = 1;

  const GOOD_SCORE = 900_000; // standalone AUC x 1e6, above the 800000 bar
  const admissionRoot = ethers.id("admission trace");

  async function deploy({ open = true } = {}) {
    const [operator, alice, bob] = await ethers.getSigners();
    const registry = await (await ethers.getContractFactory("ContributorRegistry")).deploy(operator.address);
    if (open) await registry.connect(operator).openRound(ROUND);
    // Staking gets you registered; the operator's attested score gets you in.
    const join = async (who, round = ROUND, cid = "Qm123") => {
      await registry.connect(who).registerContributor(round, datasetHash, cid, { value: MIN_STAKE });
      await registry.connect(operator).admitContributor(round, who.address, GOOD_SCORE, admissionRoot);
    };
    return { operator, alice, bob, registry, join };
  }

  it("registers a sufficiently staked contributor", async function () {
    const { alice, registry } = await deploy();
    await expect(registry.connect(alice).registerContributor(ROUND, datasetHash, "Qm123", { value: MIN_STAKE }))
      .to.emit(registry, "ContributorRegistered")
      .withArgs(ROUND, alice.address, datasetHash, "Qm123");
    // Staked, but not yet in the set anything downstream counts over.
    expect(await registry.contributorCount(ROUND)).to.equal(0n);
    expect(await registry.isAdmitted(ROUND, alice.address)).to.equal(false);
  });

  describe("the quality gate", function () {
    it("admits a staked contributor at or above the bar, once, operator only", async function () {
      const { operator, alice, bob, registry } = await deploy();
      await registry.connect(alice).registerContributor(ROUND, datasetHash, "Qm123", { value: MIN_STAKE });

      await expect(
        registry.connect(alice).admitContributor(ROUND, alice.address, GOOD_SCORE, admissionRoot)
      ).to.be.revertedWith("ContributorRegistry: not operator");
      await expect(
        registry.connect(operator).admitContributor(ROUND, bob.address, GOOD_SCORE, admissionRoot)
      ).to.be.revertedWith("ContributorRegistry: not registered");

      await expect(registry.connect(operator).admitContributor(ROUND, alice.address, GOOD_SCORE, admissionRoot))
        .to.emit(registry, "ContributorAdmitted")
        .withArgs(ROUND, alice.address, GOOD_SCORE);

      expect(await registry.contributorCount(ROUND)).to.equal(1n);
      expect(await registry.contributorList(ROUND, 0)).to.equal(alice.address);
      expect(await registry.isAdmitted(ROUND, alice.address)).to.equal(true);

      await expect(
        registry.connect(operator).admitContributor(ROUND, alice.address, GOOD_SCORE, admissionRoot)
      ).to.be.revertedWith("ContributorRegistry: already admitted");
    });

    it("refuses a score below the bar, and an admission with no trace to show", async function () {
      const { operator, alice, registry } = await deploy();
      await registry.connect(alice).registerContributor(ROUND, datasetHash, "Qm123", { value: MIN_STAKE });

      const bar = await registry.QUALITY_BAR();
      await expect(
        registry.connect(operator).admitContributor(ROUND, alice.address, bar - 1n, admissionRoot)
      ).to.be.revertedWith("ContributorRegistry: below the quality bar");
      await expect(
        registry.connect(operator).admitContributor(ROUND, alice.address, bar, ethers.ZeroHash)
      ).to.be.revertedWith("ContributorRegistry: no admission trace");

      await registry.connect(operator).admitContributor(ROUND, alice.address, bar, admissionRoot);
      expect((await registry.contributors(ROUND, alice.address)).admissionScore).to.equal(bar);
    });

    it("still lets a contributor who was never admitted withdraw their stake", async function () {
      const { operator, alice, bob, registry } = await deploy();
      await registry.connect(bob).registerContributor(ROUND, datasetHash, "Qm999", { value: MIN_STAKE });
      await registry.connect(alice).registerContributor(ROUND, datasetHash, "Qm123", { value: MIN_STAKE });
      await registry.connect(operator).admitContributor(ROUND, alice.address, GOOD_SCORE, admissionRoot);
      await registry.connect(operator).closeRegistration(ROUND);

      await network.provider.send("evm_increaseTime", [7 * 24 * 3600 + 1]);
      await expect(registry.connect(bob).withdrawStake(ROUND)).to.changeEtherBalance(bob, MIN_STAKE);
    });
  });

  it("re-arms the seed when its block ages out, instead of stranding the round", async function () {
    const { operator, alice, registry, join } = await deploy();
    await join(alice);
    await registry.connect(operator).closeRegistration(ROUND);
    await network.provider.send("hardhat_mine", ["0x3"]);

    // Still available, so there is nothing to recover from.
    await expect(registry.rearmSeed(ROUND)).to.be.revertedWith("ContributorRegistry: seed is still available");

    await network.provider.send("hardhat_mine", ["0x200"]); // past blockhash's 256-block window
    await expect(registry.revealSeed(ROUND)).to.be.revertedWith(
      "ContributorRegistry: blockhash expired; call rearmSeed"
    );

    // Anyone may re-arm: an operator stalling for a seed it likes better would
    // otherwise pay nothing for the attempt.
    await expect(registry.connect(alice).rearmSeed(ROUND)).to.emit(registry, "SeedRearmed");
    await network.provider.send("hardhat_mine", ["0x3"]);
    await registry.revealSeed(ROUND);
    expect(await registry.seed(ROUND)).to.not.equal(ethers.ZeroHash);
  });

  it("rejects stake below MIN_STAKE", async function () {
    const { alice, registry } = await deploy();
    await expect(
      registry.connect(alice).registerContributor(ROUND, datasetHash, "Qm123", { value: MIN_STAKE - 1n })
    ).to.be.revertedWith("ContributorRegistry: insufficient stake");
  });

  it("rejects double registration in the same round", async function () {
    const { alice, registry } = await deploy();
    await registry.connect(alice).registerContributor(ROUND, datasetHash, "Qm123", { value: MIN_STAKE });
    await expect(
      registry.connect(alice).registerContributor(ROUND, datasetHash, "Qm456", { value: MIN_STAKE })
    ).to.be.revertedWith("ContributorRegistry: already registered");
  });

  it("lets the same contributor register again in a later round", async function () {
    // The whole point of scoping by round: one registration per address for the
    // lifetime of the deployment meant a contributor could never contribute twice.
    const { operator, alice, registry, join } = await deploy();
    await join(alice);

    await registry.connect(operator).openRound(2);
    await expect(registry.connect(alice).registerContributor(2, datasetHash, "Qm456", { value: MIN_STAKE }))
      .to.emit(registry, "ContributorRegistered")
      .withArgs(2, alice.address, datasetHash, "Qm456");
    await registry.connect(operator).admitContributor(2, alice.address, GOOD_SCORE, admissionRoot);

    expect(await registry.contributorCount(ROUND)).to.equal(1n);
    expect(await registry.contributorCount(2)).to.equal(1n);
  });

  it("refuses registration for a round that was never opened", async function () {
    const { alice, registry } = await deploy({ open: false });
    await expect(
      registry.connect(alice).registerContributor(ROUND, datasetHash, "Qm123", { value: MIN_STAKE })
    ).to.be.revertedWith("ContributorRegistry: registration not open");
    // "No such round" is now a state the chain can express.
    expect(await registry.roundExists(ROUND)).to.equal(false);
  });

  it("only the operator opens rounds, and only once", async function () {
    const { operator, alice, registry } = await deploy({ open: false });
    await expect(registry.connect(alice).openRound(ROUND)).to.be.revertedWith("ContributorRegistry: not operator");
    await registry.connect(operator).openRound(ROUND);
    await expect(registry.connect(operator).openRound(ROUND)).to.be.revertedWith(
      "ContributorRegistry: round already exists"
    );
  });

  it("closeRegistration is operator-only and requires contributors", async function () {
    const { operator, alice, registry } = await deploy();
    await expect(registry.connect(alice).closeRegistration(ROUND)).to.be.revertedWith(
      "ContributorRegistry: not operator"
    );
    await expect(registry.connect(operator).closeRegistration(ROUND)).to.be.revertedWith(
      "ContributorRegistry: no admitted contributors"
    );
  });

  it("blocks registration after close, and reveals a non-zero seed once", async function () {
    const { operator, alice, bob, registry, join } = await deploy();
    await join(alice);
    await registry.connect(operator).closeRegistration(ROUND);

    expect(await registry.registrationOpen(ROUND)).to.equal(false);
    await expect(
      registry.connect(bob).registerContributor(ROUND, datasetHash, "Qm999", { value: MIN_STAKE })
    ).to.be.revertedWith("ContributorRegistry: registration not open");

    await expect(registry.revealSeed(ROUND)).to.be.revertedWith("ContributorRegistry: seed block not mined yet");
    await network.provider.send("evm_mine");
    await network.provider.send("evm_mine");
    await network.provider.send("evm_mine");

    await registry.revealSeed(ROUND);
    expect(await registry.seed(ROUND)).to.not.equal(ethers.ZeroHash);
    await expect(registry.revealSeed(ROUND)).to.be.revertedWith("ContributorRegistry: seed already revealed");
  });

  it("returns a stake only after the lock, only once, and keeps the registration", async function () {
    const { operator, alice, bob, registry, join } = await deploy();
    await join(alice);
    await expect(registry.connect(alice).withdrawStake(ROUND)).to.be.revertedWith(
      "ContributorRegistry: registration still open"
    );

    await registry.connect(operator).closeRegistration(ROUND);
    await expect(registry.connect(alice).withdrawStake(ROUND)).to.be.revertedWith(
      "ContributorRegistry: stake still locked"
    );

    await network.provider.send("evm_increaseTime", [7 * 24 * 3600 + 1]);
    await network.provider.send("evm_mine");
    await expect(registry.connect(bob).withdrawStake(ROUND)).to.be.revertedWith(
      "ContributorRegistry: nothing to withdraw"
    );
    await expect(registry.connect(alice).withdrawStake(ROUND)).to.changeEtherBalance(alice, MIN_STAKE);
    await expect(registry.connect(alice).withdrawStake(ROUND)).to.be.revertedWith(
      "ContributorRegistry: nothing to withdraw"
    );
    expect((await registry.contributors(ROUND, alice.address)).datasetHash).to.equal(datasetHash);
  });

  it("keeps each round's seed separate", async function () {
    const { operator, alice, registry, join } = await deploy();
    await join(alice);
    await registry.connect(operator).closeRegistration(ROUND);
    for (let i = 0; i < 3; i++) await network.provider.send("evm_mine");
    await registry.revealSeed(ROUND);

    // Round two has not even opened, so it has no seed of its own.
    expect(await registry.seed(2)).to.equal(ethers.ZeroHash);
    expect(await registry.seed(ROUND)).to.not.equal(ethers.ZeroHash);
  });
});
