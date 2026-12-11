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
    await expect(registry.connect(operator).commitModel(1, root, 100, 6))
      .to.emit(registry, "ModelCommitted")
      .withArgs(1, root, 100, 6);
    expect(await registry.isCommitted(1)).to.equal(true);
    // Scoped per round: committing round 1 says nothing about round 2.
    expect(await registry.isCommitted(2)).to.equal(false);
  });

  it("lets a different round commit its own model", async function () {
    const { operator, registry } = await deploy();
    const other = ethers.keccak256(ethers.toUtf8Bytes("model-2"));
    await registry.connect(operator).commitModel(1, root, 100, 6);
    await registry.connect(operator).commitModel(2, other, 50, 4);

    expect((await registry.models(1)).merkleRoot).to.equal(root);
    expect((await registry.models(2)).merkleRoot).to.equal(other);
  });

  it("refuses to hand out a model for a round that has none", async function () {
    const { registry } = await deploy();
    await expect(registry.requireModel(7)).to.be.revertedWith(
      "ModelRegistry: no model committed for this round"
    );
  });

  it("rejects nTrees above MAX_TREES", async function () {
    const { operator, registry } = await deploy();
    await expect(registry.connect(operator).commitModel(1, root, 151, 6)).to.be.revertedWith(
      "ModelRegistry: nTrees out of bounds"
    );
  });

  it("rejects maxDepth above MAX_DEPTH", async function () {
    const { operator, registry } = await deploy();
    await expect(registry.connect(operator).commitModel(1, root, 100, 7)).to.be.revertedWith(
      "ModelRegistry: maxDepth out of bounds"
    );
  });

  it("rejects a second commit", async function () {
    const { operator, registry } = await deploy();
    await registry.connect(operator).commitModel(1, root, 100, 6);
    await expect(registry.connect(operator).commitModel(1, root, 100, 6)).to.be.revertedWith(
      "ModelRegistry: already committed"
    );
  });

  it("commits the marginal totals the payout split is derived from, once", async function () {
    const { registry, operator, other } = await deploy();
    await expect(registry.connect(other).commitTotals(1, [1, 2])).to.be.revertedWith("ModelRegistry: not operator");
    await expect(registry.connect(operator).commitTotals(1, [])).to.be.revertedWith("ModelRegistry: no totals");

    await registry.connect(operator).commitTotals(1, [250000, -1000, 0]);
    expect((await registry.totals(1)).map(Number)).to.deep.equal([250000, -1000, 0]);
    expect(await registry.total(1, 1)).to.equal(-1000n);
    expect(await registry.totalsCount(1)).to.equal(3n);
    await expect(registry.total(1, 3)).to.be.revertedWith("ModelRegistry: no total for that contributor");

    await expect(registry.connect(operator).commitTotals(1, [1, 2, 3])).to.be.revertedWith(
      "ModelRegistry: totals already committed"
    );
  });

  it("rejects commits from a non-operator", async function () {
    const { other, registry } = await deploy();
    await expect(registry.connect(other).commitModel(1, root, 100, 6)).to.be.revertedWith(
      "ModelRegistry: not operator"
    );
  });
});
