"""Merkle tree over the model's running sum after each tree, for the disputed
validation point.

Must match DisputeGame._requireSum exactly:
    leaf = keccak256(abi.encode(uint256 index, int256 partialSum))
with ordered (not sorted) pair hashing, so each index has exactly one slot.
"""

from __future__ import annotations

from typing import List

from eth_abi import encode
from web3 import Web3

from .merkle_utils import merkle_proof, merkle_root, ordered_pair


def tree_leaf(index: int, partial_sum_fixed_point: int) -> bytes:
    return Web3.keccak(encode(["uint256", "int256"], [index, partial_sum_fixed_point]))


def build_partial_sum_tree(values_fixed_point: List[int]) -> bytes:
    return merkle_root([tree_leaf(i, v) for i, v in enumerate(values_fixed_point)], ordered_pair)


def partial_sum_proof(values_fixed_point: List[int], index: int) -> List[bytes]:
    return merkle_proof([tree_leaf(i, v) for i, v in enumerate(values_fixed_point)], index, ordered_pair)
