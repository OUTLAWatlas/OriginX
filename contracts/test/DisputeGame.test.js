const { expect } = require("chai");
const { ethers } = require("hardhat");
const { orderedPair, merkleRoot, merkleProof } = require("./helpers/merkle");

// A leaf-only "tree": 8 bytes, sentinel-flagged, always returns fixedPointValue.
// Stands in for a real XGBoost tree so this test doesn't depend on M2 (Shapley) yet.
function encodeLeafOnlyTree(fixedPointValue) {
  const buf = Buffer.alloc(8);
  buf.writeInt32BE(fixedPointValue, 2);
  buf[6] = 0xff;
  return ethers.hexlify(buf);
}

const abiCoder = ethers.AbiCoder.defaultAbiCoder();

const outputLeaf = (i, v) => ethers.keccak256(abiCoder.encode(["uint256", "int256"], [i, v]));

describe("DisputeGame (synthetic fixture — no real Shapley yet, see M2)", function () {
  const MIN_BOND = ethers.parseEther("0.01");

  async function deploy() {
    const [operator, challenger, stranger] = await ethers.getSigners();
    const oracle = operator;

    const modelRegistry = await (await ethers.getContractFactory("ModelRegistry")).deploy(operator.address);
    const disputeGame = await (
      await ethers.getContractFactory("DisputeGame")
    ).deploy(await modelRegistry.getAddress(), operator.address);

    // Two single-leaf synthetic trees standing in for a real 2-tree XGBoost ensemble.
    // Model-tree leaves are keccak256(abi.encode(index, treeHash)) to match
    // DisputeGame.submitTreeProof's treeLeaf construction.
    const tree0 = encodeLeafOnlyTree(30000); // 3.0000
    const tree1 = encodeLeafOnlyTree(20000); // 2.0000
    const treeHashes = [ethers.keccak256(tree0), ethers.keccak256(tree1)];
    const modelLeaves = treeHashes.map((h, i) => ethers.keccak256(abiCoder.encode(["uint256", "bytes32"], [i, h])));
    const modelRoot = merkleRoot(modelLeaves);

    await modelRegistry.connect(operator).commitModel(1, modelRoot, 2, 1);

    const inputX = ethers.hexlify(Buffer.from([0, 0])); // unused by a leaf-only tree
    const inputXHash = ethers.keccak256(inputX);

    return { challenger, oracle, stranger, disputeGame, tree1, modelLeaves, inputX, inputXHash };
  }

  // `committed` is what the oracle says tree 1 returned (the truth is 20000).
  async function runToTreeProof({ challenger, oracle, disputeGame, inputXHash }, committed = 20000n, l2Leaves) {
    // Level 1: synthetic 4-step eval trace, converges to step 0 in two rounds.
    const tupleHashes = [0, 1, 2, 3].map((i) => ethers.keccak256(ethers.toUtf8Bytes(`tuple-${i}`)));
    const l1Leaves = tupleHashes.map((h, i) => ethers.keccak256(abiCoder.encode(["uint256", "bytes32"], [i, h])));
    const evalRoot = merkleRoot(l1Leaves);

    await disputeGame.connect(challenger).initiateDispute(1, evalRoot, 4, 0, { value: MIN_BOND }); // 0 = DisputeKind.PROVIDER
    await disputeGame.connect(oracle).respondToDispute(1, { value: MIN_BOND });
    await disputeGame.connect(challenger).bisectL1(1, 2, tupleHashes[2], merkleProof(l1Leaves, 2), true);
    await disputeGame.connect(challenger).bisectL1(1, 1, tupleHashes[1], merkleProof(l1Leaves, 1), true);

    // Level 2: 2-tree model, one bisection round isolates tree index 1.
    l2Leaves ??= [outputLeaf(0, 30000n), outputLeaf(1, committed)];

    await disputeGame.connect(oracle).commitL2(1, merkleRoot(l2Leaves, orderedPair), inputXHash);
    await disputeGame.connect(challenger).bisectL2(1, 1, committed, merkleProof(l2Leaves, 1, orderedPair), false);
    return merkleProof(l2Leaves, 1, orderedPair);
  }

  it("challenger wins when the oracle lies about the isolated tree's output", async function () {
    const fx = await deploy();
    const lieDelta = 99999n; // real leaf value is 20000
    const outputProof = await runToTreeProof(fx, lieDelta);

    const modelProof = merkleProof(fx.modelLeaves, 1);

    await expect(
      fx.disputeGame.connect(fx.oracle).submitTreeProof(1, fx.tree1, modelProof, fx.inputX, lieDelta, outputProof)
    )
      .to.emit(fx.disputeGame, "DisputeResolved")
      .withArgs(1, fx.challenger.address, "oracle traversal contradicted on-chain");

    expect((await fx.disputeGame.disputes(1)).state).to.equal(5n); // RESOLVED_CHALLENGER_WINS
  });

  it("oracle wins when the tree proof matches its claim", async function () {
    const fx = await deploy();
    const honestDelta = 20000n;
    const outputProof = await runToTreeProof(fx, honestDelta);

    const modelProof = merkleProof(fx.modelLeaves, 1);

    await expect(
      fx.disputeGame.connect(fx.oracle).submitTreeProof(1, fx.tree1, modelProof, fx.inputX, honestDelta, outputProof)
    )
      .to.emit(fx.disputeGame, "DisputeResolved")
      .withArgs(1, fx.oracle.address, "oracle traversal verified correct");

    expect((await fx.disputeGame.disputes(1)).state).to.equal(6n); // RESOLVED_ORACLE_WINS
  });

  describe("attacks", function () {
    it("lets nobody but the operator answer a dispute", async function () {
      const { challenger, stranger, disputeGame } = await deploy();
      await disputeGame.connect(challenger).initiateDispute(1, ethers.id("root"), 4, 1, { value: MIN_BOND });

      for (const impostor of [challenger, stranger]) {
        await expect(
          disputeGame.connect(impostor).respondToDispute(1, { value: MIN_BOND })
        ).to.be.revertedWith("DisputeGame: only the operator can respond");
      }
    });

    it("does not let the challenger submit the terminal proof", async function () {
      const fx = await deploy();
      const outputProof = await runToTreeProof(fx);
      await expect(
        fx.disputeGame
          .connect(fx.challenger)
          .submitTreeProof(1, fx.tree1, merkleProof(fx.modelLeaves, 1), fx.inputX, 1n, outputProof)
      ).to.be.revertedWith("DisputeGame: only oracle");
    });

    it("does not let a lying oracle claim the true value at the end", async function () {
      const fx = await deploy();
      const outputProof = await runToTreeProof(fx, 99999n);
      await expect(
        fx.disputeGame
          .connect(fx.oracle)
          .submitTreeProof(1, fx.tree1, merkleProof(fx.modelLeaves, 1), fx.inputX, 20000n, outputProof)
      ).to.be.revertedWith("DisputeGame: invalid partial sum proof");
    });

    it("does not let the oracle commit both the lie and the truth for one tree", async function () {
      const fx = await deploy();
      // Truth hidden in tree 0's slot, lie in tree 1's own slot.
      const leaves = [outputLeaf(1, 20000n), outputLeaf(1, 99999n)];
      await runToTreeProof(fx, 99999n, leaves);
      await expect(
        fx.disputeGame
          .connect(fx.oracle)
          .submitTreeProof(1, fx.tree1, merkleProof(fx.modelLeaves, 1), fx.inputX, 20000n, [leaves[1]])
      ).to.be.revertedWith("DisputeGame: invalid partial sum proof");
    });

    it("does not let the oracle steer the bisection", async function () {
      const { challenger, oracle, disputeGame } = await deploy();
      await disputeGame.connect(challenger).initiateDispute(1, ethers.id("root"), 4, 0, { value: MIN_BOND });
      await disputeGame.connect(oracle).respondToDispute(1, { value: MIN_BOND });
      await expect(disputeGame.connect(oracle).bisectL1(1, 2, ethers.ZeroHash, [], true)).to.be.revertedWith(
        "DisputeGame: only challenger"
      );
    });
  });
});
