// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.39;

/// Test-only casino wallets. Never deployed outside the local test EVM.

/// A treasury that can receive money but cannot make calls: it could never send setSweeper or a sweep to the factory.
/// The deployment script refuses such a treasury (scripts/crypto-gateway/testnet-setup.ts).
contract TestReceiveOnlyTreasury {
    receive() external payable {}
}
