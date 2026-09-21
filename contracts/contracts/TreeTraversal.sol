// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice Walks a single serialized XGBoost decision tree on-chain.
/// Node encoding: 8 bytes/slot, root at index 0.
///   bytes 0-1: featureIndex (uint16 BE)      bytes 2-5: threshold/leafValue (int32 BE, fixed-point x1e4)
///   byte 6:    leftChildIdx (0xFF = leaf)     byte 7: rightChildIdx
library TreeTraversal {
    uint256 internal constant MAX_DEPTH = 6;
    uint256 internal constant NODE_SIZE = 8;
    uint8 internal constant LEAF_SENTINEL = 0xFF;

    struct Node {
        uint16 featureIndex;
        int32 value; // threshold for internal nodes, leaf value for leaves
        uint8 leftChildIdx;
        uint8 rightChildIdx;
        bool isLeaf;
    }

    function _readUint16(bytes calldata data, uint256 offset) private pure returns (uint16) {
        return (uint16(uint8(data[offset])) << 8) | uint16(uint8(data[offset + 1]));
    }

    function _readInt32(bytes calldata data, uint256 offset) private pure returns (int32) {
        uint32 v = (uint32(uint8(data[offset])) << 24) | (uint32(uint8(data[offset + 1])) << 16)
            | (uint32(uint8(data[offset + 2])) << 8) | uint32(uint8(data[offset + 3]));
        return int32(v);
    }

    function decodeNode(bytes calldata treeData, uint256 nodeIdx) internal pure returns (Node memory node) {
        uint256 offset = nodeIdx * NODE_SIZE;
        require(offset + NODE_SIZE <= treeData.length, "TreeTraversal: node out of bounds");

        node.featureIndex = _readUint16(treeData, offset);
        node.value = _readInt32(treeData, offset + 2);
        node.leftChildIdx = uint8(treeData[offset + 6]);
        node.rightChildIdx = uint8(treeData[offset + 7]);
        node.isLeaf = node.leftChildIdx == LEAF_SENTINEL;
    }

    /// @dev inputX layout: [2 bytes n_features][n * 4 bytes feature values, int32 BE fixed-point x1e4]
    function decodeFeature(bytes calldata inputX, uint16 featureIdx) internal pure returns (int32) {
        uint256 offset = 2 + uint256(featureIdx) * 4;
        require(offset + 4 <= inputX.length, "TreeTraversal: feature out of bounds");
        return _readInt32(inputX, offset);
    }

    function traverse(bytes calldata treeData, bytes calldata inputX) internal pure returns (int32) {
        uint256 nodeIdx = 0;
        for (uint256 depth = 0; depth <= MAX_DEPTH; depth++) {
            Node memory node = decodeNode(treeData, nodeIdx);
            if (node.isLeaf) {
                return node.value;
            }
            int32 featureValue = decodeFeature(inputX, node.featureIndex);
            nodeIdx = featureValue <= node.value ? node.leftChildIdx : node.rightChildIdx;
        }
        revert("TreeTraversal: exceeded max depth");
    }
}
