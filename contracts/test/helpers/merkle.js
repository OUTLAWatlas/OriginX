const { ethers } = require("hardhat");

// Sorted-pair keccak256, matches OpenZeppelin's MerkleProof.verify.
function keccakPair(a, b) {
  const [x, y] = BigInt(a) <= BigInt(b) ? [a, b] : [b, a];
  return ethers.keccak256(ethers.concat([x, y]));
}

// Left-then-right, for the per-tree output tree, where position matters.
function orderedPair(a, b) {
  return ethers.keccak256(ethers.concat([a, b]));
}

function merkleRoot(leaves, pair = keccakPair) {
  let layer = [...leaves];
  while (layer.length & (layer.length - 1)) layer.push(layer[layer.length - 1]);
  while (layer.length > 1) {
    const next = [];
    for (let i = 0; i < layer.length; i += 2) next.push(pair(layer[i], layer[i + 1]));
    layer = next;
  }
  return layer[0];
}

function merkleProof(leaves, index, pair = keccakPair) {
  let layer = [...leaves];
  while (layer.length & (layer.length - 1)) layer.push(layer[layer.length - 1]);
  const proof = [];
  let idx = index;
  while (layer.length > 1) {
    proof.push(layer[idx ^ 1]);
    const next = [];
    for (let i = 0; i < layer.length; i += 2) next.push(pair(layer[i], layer[i + 1]));
    layer = next;
    idx = Math.floor(idx / 2);
  }
  return proof;
}

module.exports = { keccakPair, orderedPair, merkleRoot, merkleProof };
