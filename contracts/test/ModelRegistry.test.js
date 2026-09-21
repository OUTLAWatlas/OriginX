const { expect } = require("chai");
const { ethers } = require("hardhat");

describe("ModelRegistry", function () {
  async function deploy() {
    const [operator, other] = await ethers.getSigners();
    const registry = await (await ethers.getContractFactory("ModelRegistry")).deploy(operator.address);
    return { operator, other, registry };
  }

  const root = ethers.keccak256(ethers.toUtf8Bytes("model"));

  it("commits a model within bounds and locks it", async function () {
    const { operator, registry } = await deploy();
    await expect(registry.connect(operator).commitModel(root, 100, 6))
      .to.emit(registry, "ModelCommitted")
      .withArgs(root, 100, 6);
    expect(await registry.modelLocked()).to.equal(true);
  });

  it("rejects nTrees above MAX_TREES", async function () {
    const { operator, registry } = await deploy();
    await expect(registry.connect(operator).commitModel(root, 151, 6)).to.be.revertedWith(
      "ModelRegistry: nTrees out of bounds"
    );
  });

  it("rejects maxDepth above MAX_DEPTH", async function () {
    const { operator, registry } = await deploy();
    await expect(registry.connect(operator).commitModel(root, 100, 7)).to.be.revertedWith(
      "ModelRegistry: maxDepth out of bounds"
    );
  });

  it("rejects a second commit", async function () {
    const { operator, registry } = await deploy();
    await registry.connect(operator).commitModel(root, 100, 6);
    await expect(registry.connect(operator).commitModel(root, 100, 6)).to.be.revertedWith(
      "ModelRegistry: already committed"
    );
  });

  it("rejects commits from a non-operator", async function () {
    const { other, registry } = await deploy();
    await expect(registry.connect(other).commitModel(root, 100, 6)).to.be.revertedWith(
      "ModelRegistry: not operator"
    );
  });
});
