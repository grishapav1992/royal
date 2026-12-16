// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.39;

/// @title Player deposit address logic.
/// @notice Every player deposit address is a minimal clone (EIP-1167) of this contract.
/// It holds no key and has no owner. Its only ability is to forward its whole
/// balance of a token, or of the native coin, to the treasury fixed at deployment.
/// Only the factory that created this logic may trigger a forward, and the factory
/// accepts only its sweeper and the treasury. The money can only ever reach the treasury.
/// The factory forwards the same way money sent by mistake to this logic itself.
/// @dev A clone runs this code by DELEGATECALL: both immutables (treasury, factory) are
/// read from this code for every clone, and msg.sender is the caller of the clone.
contract RoyalDepositForwarder {
    /// @notice Casino wallet that receives every forwarded amount.
    address public immutable treasury;
    /// @notice The factory that created this logic, the only caller allowed to forward.
    address public immutable factory;

    error ZeroTreasury();
    error NotFactory(address caller);
    error TokenCallFailed(address token);
    error NativeTransferFailed();

    constructor(address treasury_) {
        if (treasury_ == address(0)) revert ZeroTreasury();
        treasury = treasury_;
        factory = msg.sender;
    }

    modifier onlyFactory() {
        if (msg.sender != factory) revert NotFactory(msg.sender);
        _;
    }

    /// @notice Accept the native coin so that a mistaken transfer can later be forwarded.
    receive() external payable {}

    /// @notice Forward the whole balance of `token` held by this address to the treasury. Factory only.
    /// @return amount Amount forwarded, zero when the balance is empty.
    function sweep(address token) external onlyFactory returns (uint256 amount) {
        amount = _balanceOf(token);
        if (amount == 0) return 0;
        // transfer(address,uint256); accepts tokens that return nothing (classic USDT) or true.
        (bool ok, bytes memory data) = token.call(abi.encodeWithSelector(0xa9059cbb, treasury, amount));
        if (!ok || (data.length != 0 && (data.length != 32 || abi.decode(data, (uint256)) != 1))) {
            revert TokenCallFailed(token);
        }
    }

    /// @notice Forward the whole native-coin balance to the treasury. Factory only.
    function sweepNative() external onlyFactory returns (uint256 amount) {
        amount = address(this).balance;
        if (amount == 0) return 0;
        (bool ok, ) = treasury.call{value: amount}("");
        if (!ok) revert NativeTransferFailed();
    }

    function _balanceOf(address token) private view returns (uint256) {
        if (token.code.length == 0) revert TokenCallFailed(token);
        // balanceOf(address)
        (bool ok, bytes memory data) = token.staticcall(abi.encodeWithSelector(0x70a08231, address(this)));
        if (!ok || data.length < 32) revert TokenCallFailed(token);
        return abi.decode(data, (uint256));
    }
}
