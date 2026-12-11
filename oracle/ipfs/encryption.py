"""Encrypt dataset bytes before they are pinned.

IPFS is public: a CID is a read capability for anyone who learns it, and the
CIDs are on-chain. Datasets were pinned as plaintext JSON, so registering a
contribution published it.

Only the oracle ever decrypts -- it has to, to screen and to train -- so this is
symmetric. AES-256-GCM, with a per-dataset key derived from one oracle secret,
through pycryptodome, which web3 already installs for keccak.

The on-chain dataset hash stays over the *plaintext* canonical bytes: it commits
to the data, not to this envelope, so encrypting changes no commitment and a
contributor can still prove which dataset they registered.
"""

from __future__ import annotations

import hashlib
import hmac
import os

from Crypto.Cipher import AES

NONCE_BYTES = 12
TAG_BYTES = 16
MAGIC = b"OXE1"  # so a plaintext pin from an older round is still readable


class EncryptionUnavailable(RuntimeError):
    """Raised rather than silently pinning a dataset in the clear."""


def _key(dataset_hash: bytes) -> bytes:
    """A distinct key per dataset, from one secret.

    HKDF-style expansion, so one leaked dataset key does not expose the secret
    or any other dataset. Keyed by the plaintext hash, which the chain already
    commits to.
    """
    secret = os.environ.get("ORACLE_DATASET_KEY", "")
    if not secret:
        raise EncryptionUnavailable(
            "ORACLE_DATASET_KEY is not set, so datasets cannot be encrypted before pinning"
        )
    prk = hmac.new(b"OriginX dataset encryption", secret.encode(), hashlib.sha256).digest()
    return hmac.new(prk, dataset_hash + b"\x01", hashlib.sha256).digest()


def encrypt(plaintext: bytes, dataset_hash: bytes) -> bytes:
    """MAGIC || nonce || tag || ciphertext."""
    nonce = os.urandom(NONCE_BYTES)
    cipher = AES.new(_key(dataset_hash), AES.MODE_GCM, nonce=nonce)
    # The hash is authenticated too, so a ciphertext cannot be re-labelled as
    # some other dataset's.
    cipher.update(dataset_hash)
    ciphertext, tag = cipher.encrypt_and_digest(plaintext)
    return MAGIC + nonce + tag + ciphertext


def decrypt(blob: bytes, dataset_hash: bytes) -> bytes:
    if not blob.startswith(MAGIC):
        return blob  # pinned before encryption existed
    nonce = blob[len(MAGIC) : len(MAGIC) + NONCE_BYTES]
    tag = blob[len(MAGIC) + NONCE_BYTES : len(MAGIC) + NONCE_BYTES + TAG_BYTES]
    cipher = AES.new(_key(dataset_hash), AES.MODE_GCM, nonce=nonce)
    cipher.update(dataset_hash)
    return cipher.decrypt_and_verify(blob[len(MAGIC) + NONCE_BYTES + TAG_BYTES :], tag)


def is_configured() -> bool:
    return bool(os.environ.get("ORACLE_DATASET_KEY"))
