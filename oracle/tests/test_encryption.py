"""A pinned dataset must not be readable by whoever learns its CID."""

import json

import pytest

from ipfs.dataset import canonical_dataset_bytes, dataset_hash
from ipfs.encryption import EncryptionUnavailable, decrypt, encrypt

X = [[1.5, -2.0], [0.25, 3.0]]
Y = [1, 0]


@pytest.fixture(autouse=True)
def _key(monkeypatch):
    monkeypatch.setenv("ORACLE_DATASET_KEY", "test-secret")


def test_round_trips_and_hides_the_plaintext():
    raw = canonical_dataset_bytes(X, Y)
    digest = dataset_hash(raw)
    blob = encrypt(raw, digest)

    assert raw not in blob
    assert b"1.5" not in blob  # nothing recognisable survives
    assert decrypt(blob, digest) == raw
    assert json.loads(decrypt(blob, digest))["X"] == X


def test_a_ciphertext_cannot_be_relabelled_as_another_dataset():
    raw = canonical_dataset_bytes(X, Y)
    blob = encrypt(raw, dataset_hash(raw))
    with pytest.raises(ValueError):
        decrypt(blob, dataset_hash(canonical_dataset_bytes([[0.0, 0.0]], [1])))


def test_tampering_is_detected():
    raw = canonical_dataset_bytes(X, Y)
    digest = dataset_hash(raw)
    blob = bytearray(encrypt(raw, digest))
    blob[-1] ^= 0xFF
    with pytest.raises(ValueError):
        decrypt(bytes(blob), digest)


def test_plaintext_pinned_before_encryption_existed_is_still_readable():
    raw = canonical_dataset_bytes(X, Y)
    assert decrypt(raw, dataset_hash(raw)) == raw


def test_refuses_to_encrypt_without_a_key(monkeypatch):
    monkeypatch.delenv("ORACLE_DATASET_KEY")
    with pytest.raises(EncryptionUnavailable):
        encrypt(b"{}", b"\x00" * 32)
