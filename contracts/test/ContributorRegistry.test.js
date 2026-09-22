const { expect } = require("chai");
const { ethers, network } = require("hardhat");

describe("ContributorRegistry", function () {
  const MIN_STAKE = ethers.parseEther("0.01");
  const datasetHash = ethers.keccak256(ethers.toUtf8Bytes("dataset-0"));

  async function deploy() {
    const [operator, alice, bob] = await ethers.getSigners();
    const registry = await (await ethers.getContractFactory("ContributorRegistry")).deploy(operator.address);
    return { operator, alice, bob, registry };
  }

  it("registers a sufficiently staked contributor", async function () {
    const { alice, registry } = await deploy();
    await expect(registry.connect(alice).registerContributor(datasetHash, "Qm123", { value: MIN_STAKE }))
      .to.emit(registry, "ContributorRegistered")
      .withArgs(alice.address, datasetHash, "Qm123");
    expect(await registry.contributorCount()).to.equal(1n);
  });

  it("rejects stake below MIN_STAKE", async function () {
    const { alice, registry } = await deploy();
    await expect(
      registry.connect(alice).registerContributor(datasetHash, "Qm123", { value: MIN_STAKE - 1n })
    ).to.be.revertedWith("ContributorRegistry: insufficient stake");
  });

  it("rejects double registration", async function () {
    const { alice, registry } = await deploy();
    await registry.connect(alice).registerContributor(datasetHash, "Qm123", { value: MIN_STAKE });
    await expect(
      registry.connect(alice).registerContributor(datasetHash, "Qm456", { value: MIN_STAKE })
    ).to.be.revertedWith("ContributorRegistry: already registered");
  });

  it("closeRegistration is operator-only and requires contributors", async function () {
    const { alice, registry } = await deploy();
    await expect(registry.connect(alice).closeRegistration()).to.be.revertedWith(
      "ContributorRegistry: not operator"
    );

    const { operator, registry: empty } = await deploy();
    await expect(empty.connect(operator).closeRegistration()).to.be.revertedWith(
      "ContributorRegistry: no contributors"
    );
  });

  it("blocks registration after close, and reveals a non-zero seed once", async function () {
    const { operator, alice, bob, registry } = await deploy();
    await registry.connect(alice).registerContributor(datasetHash, "Qm123", { value: MIN_STAKE });
    await registry.connect(operator).closeRegistration();

    await expect(
      registry.connect(bob).registerContributor(datasetHash, "Qm789", { value: MIN_STAKE })
    ).to.be.revertedWith("ContributorRegistry: registration closed");

    await expect(registry.connect(bob).revealSeed()).to.be.revertedWith(
      "ContributorRegistry: seed block not mined yet"
    );

    await network.provider.send("evm_mine");
    await network.provider.send("evm_mine");
    await network.provider.send("evm_mine");

    await expect(registry.connect(bob).revealSeed()).to.emit(registry, "SeedRevealed");
    expect(await registry.seed()).to.not.equal(ethers.ZeroHash);

    await expect(registry.connect(bob).revealSeed()).to.be.revertedWith(
      "ContributorRegistry: seed already revealed"
    );
  });
});
