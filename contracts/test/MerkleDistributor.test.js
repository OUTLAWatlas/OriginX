const { expect } = require("chai");
const { ethers } = require("hardhat");
const { merkleRoot, merkleProof } = require("./helpers/merkle");

const abiCoder = ethers.AbiCoder.defaultAbiCoder();

function leafFor(address, amount) {
  return ethers.keccak256(abiCoder.encode(["address", "uint256"], [address, amount]));
}

describe("MerkleDistributor", function () {
  async function deploy() {
    const [operator, alice, bob, carol] = await ethers.getSigners();
    const token = await (await ethers.getContractFactory("TestToken")).deploy(ethers.parseEther("1000"));
    const distributor = await (
      await ethers.getContractFactory("MerkleDistributor")
    ).deploy(await token.getAddress(), operator.address);
    await token.connect(operator).transfer(await distributor.getAddress(), ethers.parseEther("100"));

    const amounts = {
      [alice.address]: ethers.parseEther("10"),
      [bob.address]: ethers.parseEther("20"),
    };
    const addresses = Object.keys(amounts);
    const leaves = addresses.map((a) => leafFor(a, amounts[a]));
    const root = merkleRoot(leaves);

    return { operator, alice, bob, carol, token, distributor, amounts, addresses, leaves, root };
  }

  it("lets a contributor claim with a valid proof", async function () {
    const { operator, alice, distributor, amounts, addresses, leaves, root } = await deploy();
    await distributor.connect(operator).postDistribution(root);

    const idx = addresses.indexOf(alice.address);
    await expect(distributor.connect(alice).claimReward(amounts[alice.address], merkleProof(leaves, idx)))
      .to.emit(distributor, "RewardClaimed")
      .withArgs(alice.address, amounts[alice.address]);

    expect(await distributor.claimed(alice.address)).to.equal(true);
  });

  it("rejects an invalid proof", async function () {
    const { operator, alice, bob, distributor, amounts, addresses, leaves, root } = await deploy();
    await distributor.connect(operator).postDistribution(root);

    const bobIdx = addresses.indexOf(bob.address);
    await expect(
      distributor.connect(alice).claimReward(amounts[alice.address], merkleProof(leaves, bobIdx))
    ).to.be.revertedWith("MerkleDistributor: invalid proof");
  });

  it("rejects a double claim", async function () {
    const { operator, alice, distributor, amounts, addresses, leaves, root } = await deploy();
    await distributor.connect(operator).postDistribution(root);
    const idx = addresses.indexOf(alice.address);
    await distributor.connect(alice).claimReward(amounts[alice.address], merkleProof(leaves, idx));

    await expect(
      distributor.connect(alice).claimReward(amounts[alice.address], merkleProof(leaves, idx))
    ).to.be.revertedWith("MerkleDistributor: already claimed");
  });

  it("rejects an amount below the dust threshold", async function () {
    const { operator, carol, distributor } = await deploy();
    const dust = ethers.parseEther("0.0001");
    const leaf = leafFor(carol.address, dust);
    const root = merkleRoot([leaf, leaf]); // pad-of-one tree just for this dust check
    await distributor.connect(operator).postDistribution(root);

    await expect(distributor.connect(carol).claimReward(dust, merkleProof([leaf, leaf], 0))).to.be.revertedWith(
      "MerkleDistributor: amount below dust threshold"
    );
  });

  it("rejects posting a distribution twice", async function () {
    const { operator, distributor, root } = await deploy();
    await distributor.connect(operator).postDistribution(root);
    await expect(distributor.connect(operator).postDistribution(root)).to.be.revertedWith(
      "MerkleDistributor: already posted"
    );
  });
});
