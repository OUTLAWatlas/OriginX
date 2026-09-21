const { expect } = require("chai");
const { ethers } = require("hardhat");

// ---- Minimal merkle helpers (sorted-pair keccak256, matches OZ MerkleProof) ----
function keccakPair(a, b) {
  const [x, y] = BigInt(a) <= BigInt(b) ? [a, b] : [b, a];
  return ethers.keccak256(ethers.concat([x, y]));
}

function merkleRoot(leaves) {
  let layer = [...leaves];
  while (layer.length & (layer.length - 1)) layer.push(layer[layer.length - 1]);
  while (layer.length > 1) {
    const next = [];
    for (let i = 0; i < layer.length; i += 2) next.push(keccakPair(layer[i], layer[i + 1]));
    layer = next;
  }
  return layer[0];
}

function merkleProof(leaves, index) {
  let layer = [...leaves];
  while (layer.length & (layer.length - 1)) layer.push(layer[layer.length - 1]);
  const proof = [];
  let idx = index;
  while (layer.length > 1) {
    proof.push(layer[idx ^ 1]);
    const next = [];
    for (let i = 0; i < layer.length; i += 2) next.push(keccakPair(layer[i], layer[i + 1]));
    layer = next;
    idx = Math.floor(idx / 2);
  }
  return proof;
}

// A leaf-only "tree": 8 bytes, sentinel-flagged, always returns fixedPointValue.
// Stands in for a real XGBoost tree so this test doesn't depend on M2 (Shapley) yet.
function encodeLeafOnlyTree(fixedPointValue) {
  const buf = Buffer.alloc(8);
  buf.writeInt32BE(fixedPointValue, 2);
  buf[6] = 0xff;
  return ethers.hexlify(buf);
}

const abiCoder = ethers.AbiCoder.defaultAbiCoder();

describe("DisputeGame (synthetic fixture — no real Shapley yet, see M2)", function () {
  const MIN_BOND = ethers.parseEther("0.01");

  async function deploy() {
    const [operator, challenger, oracle] = await ethers.getSigners();

    const modelRegistry = await (await ethers.getContractFactory("ModelRegistry")).deploy(operator.address);
    const disputeGame = await (
      await ethers.getContractFactory("DisputeGame")
    ).deploy(await modelRegistry.getAddress());

    // Two single-leaf synthetic trees standing in for a real 2-tree XGBoost ensemble.
    // Model-tree leaves are keccak256(abi.encode(index, treeHash)) to match
    // DisputeGame.submitTreeProof's treeLeaf construction.
    const tree0 = encodeLeafOnlyTree(30000); // 3.0000
    const tree1 = encodeLeafOnlyTree(20000); // 2.0000
    const treeHashes = [ethers.keccak256(tree0), ethers.keccak256(tree1)];
    const modelLeaves = treeHashes.map((h, i) => ethers.keccak256(abiCoder.encode(["uint256", "bytes32"], [i, h])));
    const modelRoot = merkleRoot(modelLeaves);

    await modelRegistry.connect(operator).commitModel(modelRoot, 2, 1);

    const inputX = ethers.hexlify(Buffer.from([0, 0])); // unused by a leaf-only tree
    const inputXHash = ethers.keccak256(inputX);

    return { challenger, oracle, disputeGame, tree1, modelLeaves, inputX, inputXHash };
  }

  async function runToTreeProof({ challenger, oracle, disputeGame, inputXHash }) {
    // Level 1: synthetic 4-step eval trace, converges to step 0 in two rounds.
    const tupleHashes = [0, 1, 2, 3].map((i) => ethers.keccak256(ethers.toUtf8Bytes(`tuple-${i}`)));
    const l1Leaves = tupleHashes.map((h, i) => ethers.keccak256(abiCoder.encode(["uint256", "bytes32"], [i, h])));
    const evalRoot = merkleRoot(l1Leaves);

    await disputeGame.connect(challenger).initiateDispute(evalRoot, 4, { value: MIN_BOND });
    await disputeGame.connect(oracle).respondToDispute(1, { value: MIN_BOND });
    await disputeGame.connect(challenger).bisectL1(1, 2, tupleHashes[2], merkleProof(l1Leaves, 2), true);
    await disputeGame.connect(challenger).bisectL1(1, 1, tupleHashes[1], merkleProof(l1Leaves, 1), true);

    // Level 2: 2-tree model, one bisection round isolates tree index 1.
    const l2Leaves = [0, 1].map((i) => ethers.keccak256(abiCoder.encode(["uint256", "int256"], [i, i])));
    const partialSumRoot = merkleRoot(l2Leaves);

    await disputeGame.connect(oracle).commitL2(1, partialSumRoot, inputXHash);
    await disputeGame.connect(challenger).bisectL2(1, 1, 1, merkleProof(l2Leaves, 1), false);
  }

  it("challenger wins when the oracle lies about the isolated tree's output", async function () {
    const fx = await deploy();
    await runToTreeProof(fx);

    const modelProof = merkleProof(fx.modelLeaves, 1);
    const lieDelta = 99999n; // real leaf value is 20000

    await expect(
      fx.disputeGame.connect(fx.oracle).submitTreeProof(1, fx.tree1, modelProof, fx.inputX, lieDelta)
    )
      .to.emit(fx.disputeGame, "DisputeResolved")
      .withArgs(1, fx.challenger.address, "oracle traversal contradicted on-chain");

    expect((await fx.disputeGame.disputes(1)).state).to.equal(5n); // RESOLVED_CHALLENGER_WINS
  });

  it("oracle wins when the tree proof matches its claim", async function () {
    const fx = await deploy();
    await runToTreeProof(fx);

    const modelProof = merkleProof(fx.modelLeaves, 1);
    const honestDelta = 20000n;

    await expect(
      fx.disputeGame.connect(fx.oracle).submitTreeProof(1, fx.tree1, modelProof, fx.inputX, honestDelta)
    )
      .to.emit(fx.disputeGame, "DisputeResolved")
      .withArgs(1, fx.oracle.address, "oracle traversal verified correct");

    expect((await fx.disputeGame.disputes(1)).state).to.equal(6n); // RESOLVED_ORACLE_WINS
  });
});
