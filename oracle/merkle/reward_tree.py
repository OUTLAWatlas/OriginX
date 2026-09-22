"""Merkle tree over per-contributor reward amounts, matching
MerkleDistributor.claimReward's leaf construction:
keccak256(abi.encode(address, amount)).
"""

from __future__ import annotations

from typing import Dict, List, Tuple

from eth_abi import encode
from web3 import Web3

from .merkle_utils import merkle_proof, merkle_root


def reward_leaf(address: str, amount: int) -> bytes:
    return Web3.keccak(encode(["address", "uint256"], [Web3.to_checksum_address(address), amount]))


def build_reward_tree(amounts: Dict[str, int]) -> Tuple[bytes, List[str], List[bytes]]:
    addresses = list(amounts.keys())
    leaves = [reward_leaf(a, amounts[a]) for a in addresses]
    return merkle_root(leaves), addresses, leaves


def reward_proof(addresses: List[str], leaves: List[bytes], address: str) -> List[bytes]:
    idx = addresses.index(address)
    return merkle_proof(leaves, idx)
