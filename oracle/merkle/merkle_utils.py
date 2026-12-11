"""Merkle tree matching OpenZeppelin's MerkleProof.verify: sorted-pair
keccak256, last-leaf padding to a power of two. Every other merkle_*.py
module in this package builds its leaves to match a specific DisputeGame.sol
leaf construction; this file only does the generic tree math.
"""

from __future__ import annotations

from typing import List

from web3 import Web3


def _keccak_pair(a: bytes, b: bytes) -> bytes:
    lo, hi = (a, b) if a <= b else (b, a)
    return Web3.keccak(lo + hi)


def ordered_pair(a: bytes, b: bytes) -> bytes:
    """Left-then-right, for trees where a leaf's position must be provable."""
    return Web3.keccak(a + b)


def build_layers(leaves: List[bytes], pair=_keccak_pair) -> List[List[bytes]]:
    if not leaves:
        raise ValueError("cannot build a Merkle tree from zero leaves")

    layer = list(leaves)
    while len(layer) & (len(layer) - 1):
        layer.append(layer[-1])

    layers = [layer]
    while len(layers[-1]) > 1:
        current = layers[-1]
        layers.append([pair(current[i], current[i + 1]) for i in range(0, len(current), 2)])
    return layers


def merkle_root(leaves: List[bytes], pair=_keccak_pair) -> bytes:
    return build_layers(leaves, pair)[-1][0]


def merkle_proof(leaves: List[bytes], index: int, pair=_keccak_pair) -> List[bytes]:
    layers = build_layers(leaves, pair)
    proof = []
    idx = index
    for layer in layers[:-1]:
        proof.append(layer[idx ^ 1])
        idx //= 2
    return proof
