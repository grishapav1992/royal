// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.39;

import {RoyalDepositForwarder} from "./RoyalDepositForwarder.sol";

/// @title Deterministic player deposit addresses.
/// @notice A player's deposit address is known before anything is deployed:
/// it is the CREATE2 address of a minimal clone (EIP-1167) of the forwarder,
/// derived from this factory address and the player's salt. Money can be sent
/// there at once. The clone is deployed only on the first sweep.
/// The factory has no owner, no upgrade path and no way to redirect funds.
contract RoyalDepositFactory {
    /// @notice Shared forwarder logic used by every clone.
    address public immutable implementation;
    /// @notice Casino wallet that receives every sweep.
    address public immutable treasury;

    event Swept(bytes32 indexed salt, address indexed depositAddress, address indexed token, uint256 amount);
    event DepositAddressDeployed(bytes32 indexed salt, address indexed depositAddress);

    error CloneDeploymentFailed(bytes32 salt);

    constructor(address treasury_) {
        RoyalDepositForwarder logic = new RoyalDepositForwarder(treasury_);
        implementation = address(logic);
        treasury = treasury_;
    }

    /// @notice Deposit address for `salt`, whether deployed or not.
    function depositAddress(bytes32 salt) public view returns (address) {
        bytes32 digest = keccak256(abi.encodePacked(bytes1(0xff), address(this), salt, keccak256(_cloneCode())));
        return address(uint160(uint256(digest)));
    }

    /// @notice Forward the whole balance of `token` from every listed deposit address.
    function sweep(bytes32[] calldata salts, address token) external {
        for (uint256 i = 0; i < salts.length; ++i) {
            address payable target = _deployed(salts[i]);
            uint256 amount = RoyalDepositForwarder(target).sweep(token);
            if (amount != 0) emit Swept(salts[i], target, token, amount);
        }
    }

    /// @notice Forward the whole native-coin balance from every listed deposit address.
    function sweepNative(bytes32[] calldata salts) external {
        for (uint256 i = 0; i < salts.length; ++i) {
            address payable target = _deployed(salts[i]);
            uint256 amount = RoyalDepositForwarder(target).sweepNative();
            if (amount != 0) emit Swept(salts[i], target, address(0), amount);
        }
    }

    function _deployed(bytes32 salt) private returns (address payable target) {
        target = payable(depositAddress(salt));
        if (target.code.length != 0) return target;
        bytes memory code = _cloneCode();
        address created;
        assembly {
            created := create2(0, add(code, 0x20), mload(code), salt)
        }
        if (created == address(0) || created != target) revert CloneDeploymentFailed(salt);
        emit DepositAddressDeployed(salt, target);
    }

    /// @dev EIP-1167 minimal proxy creation code pointing at `implementation`.
    function _cloneCode() private view returns (bytes memory) {
        return abi.encodePacked(
            hex"3d602d80600a3d3981f3363d3d373d3d3d363d73",
            implementation,
            hex"5af43d82803e903d91602b57fd5bf3"
        );
    }
}
