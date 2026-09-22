"""XGBoost tree JSON -> the 8-bytes-per-node calldata format TreeTraversal.sol
walks on-chain, plus the model Merkle tree committed by ModelRegistry.

Node layout (must match contracts/contracts/TreeTraversal.sol exactly):
  bytes 0-1: featureIndex (uint16 BE)      bytes 2-5: threshold/leafValue (int32 BE, x1e4)
  byte 6:    leftChildIdx (0xFF = leaf)     byte 7: rightChildIdx
Root is always array index 0; XGBoost's own `nodeid` numbering is reused
directly as the array index, since `yes`/`no` already reference those ids.

ponytail: split uses `<=` (matching DisputeGame's `<=`), XGBoost's own
convention is strict `<`. Only affects inputs exactly equal to a threshold
(measure zero for float splits) -- align both to `<` if that ever matters.
"""

from __future__ import annotations

from typing import Dict, List, Tuple

from eth_abi import encode
from web3 import Web3

from merkle.merkle_utils import merkle_proof, merkle_root

FIXED_POINT = 10_000


def _flatten(tree_dump: dict) -> Dict[int, dict]:
    nodes: Dict[int, dict] = {}

    def walk(node: dict) -> None:
        nodes[node["nodeid"]] = node
        for child in node.get("children", []):
            walk(child)

    walk(tree_dump)
    return nodes


def serialize_tree_to_calldata(tree_dump: dict) -> bytes:
    nodes = _flatten(tree_dump)
    max_idx = max(nodes)
    if max_idx > 255:
        raise ValueError(f"tree has {max_idx + 1} nodes; TreeTraversal.sol supports at most 256 (uint8 indices)")

    buf = bytearray((max_idx + 1) * 8)
    for idx, node in nodes.items():
        offset = idx * 8
        if "leaf" in node:
            leaf_fp = int(round(node["leaf"] * FIXED_POINT))
            buf[offset + 2 : offset + 6] = leaf_fp.to_bytes(4, "big", signed=True)
            buf[offset + 6] = 0xFF
        else:
            feature_idx = int(node["split"].lstrip("f"))
            threshold_fp = int(round(node["split_condition"] * FIXED_POINT))
            buf[offset : offset + 2] = feature_idx.to_bytes(2, "big")
            buf[offset + 2 : offset + 6] = threshold_fp.to_bytes(4, "big", signed=True)
            buf[offset + 6] = node["yes"]
            buf[offset + 7] = node["no"]

    return bytes(buf)


def hash_tree_canonical(tree_dump: dict) -> bytes:
    return Web3.keccak(serialize_tree_to_calldata(tree_dump))


def evaluate_tree_fixed_point(tree_dump: dict, feature_values_fixed: List[int]) -> int:
    """Walk the tree exactly as TreeTraversal.sol would, on pre-rounded
    fixed-point feature values. This is how the oracle knows, off-chain,
    what claimedPartialSumDelta to submit for a given tree + input."""
    nodes = _flatten(tree_dump)
    idx = 0
    for _ in range(len(nodes) + 1):
        node = nodes[idx]
        if "leaf" in node:
            return int(round(node["leaf"] * FIXED_POINT))
        feature_idx = int(node["split"].lstrip("f"))
        threshold_fixed = int(round(node["split_condition"] * FIXED_POINT))
        idx = node["yes"] if feature_values_fixed[feature_idx] <= threshold_fixed else node["no"]
    raise ValueError("tree evaluation did not terminate at a leaf")


def encode_input_x(feature_values: List[float]) -> bytes:
    """[2 bytes n_features][n * 4 bytes int32 BE fixed-point x1e4] -- matches
    TreeTraversal.decodeFeature's expected layout."""
    buf = bytearray(2 + 4 * len(feature_values))
    buf[0:2] = len(feature_values).to_bytes(2, "big")
    for i, val in enumerate(feature_values):
        fp = int(round(val * FIXED_POINT))
        buf[2 + i * 4 : 6 + i * 4] = fp.to_bytes(4, "big", signed=True)
    return bytes(buf)


def _model_leaf(index: int, tree_hash: bytes) -> bytes:
    """Matches DisputeGame.submitTreeProof's treeLeaf construction:
    keccak256(abi.encode(uint256 index, bytes32 treeHash))."""
    return Web3.keccak(encode(["uint256", "bytes32"], [index, tree_hash]))


def build_model_tree(tree_dumps: List[dict]) -> Tuple[bytes, List[bytes]]:
    """Returns (model_merkle_root, tree_hashes) for ModelRegistry.commitModel."""
    tree_hashes = [hash_tree_canonical(t) for t in tree_dumps]
    leaves = [_model_leaf(i, h) for i, h in enumerate(tree_hashes)]
    return merkle_root(leaves), tree_hashes


def model_tree_proof(tree_hashes: List[bytes], index: int) -> List[bytes]:
    leaves = [_model_leaf(i, h) for i, h in enumerate(tree_hashes)]
    return merkle_proof(leaves, index)
