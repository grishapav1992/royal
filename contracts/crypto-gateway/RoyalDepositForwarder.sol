// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.39;

/// @title Player deposit address logic.
/// @notice Every player deposit address is a minimal clone of this contract.
/// It holds no key and has no owner. Its only ability is to forward its whole
/// balance of a token, or of the native coin, to the treasury fixed at deployment.
/// Anyone may trigger a forward: the money can only ever reach the treasury.
contract RoyalDepositForwarder {
    /// @notice Casino wallet that receives every forwarded amount.
    address public immutable treasury;

    error ZeroTreasury();
    error TokenCallFailed(address token);
    error NativeTransferFailed();

    constructor(address treasury_) {
        if (treasury_ == address(0)) revert ZeroTreasury();
        treasury = treasury_;
    }

    /// @notice Accept the native coin so that a mistaken transfer can later be forwarded.
    receive() external payable {}

    /// @notice Forward the whole balance of `token` held by this address to the treasury.
    /// @return amount Amount forwarded, zero when the balance is empty.
    function sweep(address token) external returns (uint256 amount) {
        amount = _balanceOf(token);
        if (amount == 0) return 0;
        // transfer(address,uint256); accepts tokens that return nothing (classic USDT) or true.
        (bool ok, bytes memory data) = token.call(abi.encodeWithSelector(0xa9059cbb, treasury, amount));
        if (!ok || (data.length != 0 && (data.length != 32 || abi.decode(data, (uint256)) != 1))) {
            revert TokenCallFailed(token);
        }
    }

    /// @notice Forward the whole native-coin balance to the treasury.
    function sweepNative() external returns (uint256 amount) {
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
