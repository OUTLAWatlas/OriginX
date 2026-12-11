"""M3 checks: merkle tree self-consistency, and a byte-for-byte cross-check
of tree_serializer against the exact fixture hand-encoded in
contracts/test/DisputeGame.test.js's encodeLeafOnlyTree(20000) -- if these
ever diverge, the Python oracle and the Solidity contract stop agreeing on
what a tree looks like.
"""

from eth_abi import encode
from web3 import Web3

from merkle.eval_trace_tree import build_eval_trace_tree, eval_trace_proof, step_leaf, tuple_hash
from merkle.merkle_utils import merkle_proof, merkle_root
from merkle.partial_sum_tree import build_partial_sum_tree, partial_sum_proof, tree_leaf
from shapley.tree_serializer import build_model_tree, encode_input_x, hash_tree_canonical, serialize_tree_to_calldata


def test_merkle_proof_round_trips_for_every_leaf():
    leaves = [Web3.keccak(text=f"leaf-{i}") for i in range(5)]  # not a power of 2
    root = merkle_root(leaves)
    for i in range(len(leaves)):
        proof = merkle_proof(leaves, i)
        computed = leaves[i]
        idx = i
        for sibling in proof:
            lo, hi = (computed, sibling) if computed <= sibling else (sibling, computed)
            computed = Web3.keccak(lo + hi)
            idx //= 2
        assert computed == root


def test_leaf_only_tree_matches_the_solidity_test_fixture():
    # encodeLeafOnlyTree(20000) in contracts/test/DisputeGame.test.js writes:
    # bytes[2:6] = int32be(20000), byte[6] = 0xff -> 000000004e20ff00
    tree_dump = {"nodeid": 0, "leaf": 2.0}  # 2.0 * 1e4 == 20000
    assert serialize_tree_to_calldata(tree_dump) == bytes.fromhex("000000004e20ff00")


def test_serialize_internal_and_leaf_nodes():
    tree_dump = {
        "nodeid": 0,
        "split": "f2",
        "split_condition": 0.5,
        "yes": 1,
        "no": 2,
        "children": [
            {"nodeid": 1, "leaf": -1.25},
            {"nodeid": 2, "leaf": 3.5},
        ],
    }
    calldata = serialize_tree_to_calldata(tree_dump)
    assert len(calldata) == 24  # 3 nodes * 8 bytes

    root = calldata[0:8]
    assert int.from_bytes(root[0:2], "big") == 2  # feature index f2
    assert int.from_bytes(root[2:6], "big", signed=True) == 5000  # 0.5 * 1e4
    assert root[6] == 1 and root[7] == 2  # child indices

    left_leaf = calldata[8:16]
    assert int.from_bytes(left_leaf[2:6], "big", signed=True) == -12500  # -1.25 * 1e4
    assert left_leaf[6] == 0xFF


def test_model_tree_root_matches_manual_leaf_construction():
    trees = [{"nodeid": 0, "leaf": 1.0}, {"nodeid": 0, "leaf": -2.0}]
    root, tree_hashes = build_model_tree(trees)

    manual_leaves = [Web3.keccak(encode(["uint256", "bytes32"], [i, h])) for i, h in enumerate(tree_hashes)]
    assert root == merkle_root(manual_leaves)
    assert tree_hashes[0] == hash_tree_canonical(trees[0])


def test_eval_trace_and_partial_sum_trees_are_provable():
    hashes = [tuple_hash(0, i, i, 0.9, 0.85, 0.05) for i in range(4)]
    root = build_eval_trace_tree(hashes)
    proof = eval_trace_proof(hashes, 2)
    leaf = step_leaf(2, hashes[2])
    idx = 2
    computed = leaf
    for sibling in proof:
        lo, hi = (computed, sibling) if computed <= sibling else (sibling, computed)
        computed = Web3.keccak(lo + hi)
        idx //= 2
    assert computed == root

    values = [10_000, -5_000, 0, 2_500]
    ps_root = build_partial_sum_tree(values)
    ps_proof = partial_sum_proof(values, 1)
    leaf2 = tree_leaf(1, values[1])
    computed2 = leaf2
    for level, sibling in enumerate(ps_proof):
        pair = sibling + computed2 if (1 >> level) & 1 else computed2 + sibling
        computed2 = Web3.keccak(pair)
    assert computed2 == ps_root


def test_encode_input_x_layout():
    encoded = encode_input_x([1.5, -0.25])
    assert encoded[0:2] == (2).to_bytes(2, "big")
    assert int.from_bytes(encoded[2:6], "big", signed=True) == 15000
    assert int.from_bytes(encoded[6:10], "big", signed=True) == -2500
