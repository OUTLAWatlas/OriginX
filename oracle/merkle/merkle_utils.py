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


def build_layers(leaves: List[bytes]) -> List[List[bytes]]:
    if not leaves:
        raise ValueError("cannot build a Merkle tree from zero leaves")

    layer = list(leaves)
    while len(layer) & (len(layer) - 1):
        layer.append(layer[-1])

    layers = [layer]
    while len(layers[-1]) > 1:
        current = layers[-1]
        layers.append([_keccak_pair(current[i], current[i + 1]) for i in range(0, len(current), 2)])
    return layers


def merkle_root(leaves: List[bytes]) -> bytes:
    return build_layers(leaves)[-1][0]


def merkle_proof(leaves: List[bytes], index: int) -> List[bytes]:
    layers = build_layers(leaves)
    proof = []
    idx = index
    for layer in layers[:-1]:
        proof.append(layer[idx ^ 1])
        idx //= 2
    return proof
