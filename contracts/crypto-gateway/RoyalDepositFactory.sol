// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.39;

import {RoyalDepositForwarder} from "./RoyalDepositForwarder.sol";

/// @title Deterministic player deposit addresses.
/// @notice A player's deposit address is known before anything is deployed:
/// it is the CREATE2 address of a minimal clone (EIP-1167) of the forwarder,
/// derived from this factory address and the player's salt. Money can be sent
/// there at once. The clone is deployed only on the first sweep.
/// Only two callers may sweep: the treasury (casino wallet) and the sweeper (the
/// casino server's gas payer). Only the treasury may replace the sweeper. Neither
/// can redirect funds: every sweep pays the immutable treasury. There is no owner,
/// no upgrade path and no other privileged function.
/// Money sent by mistake to the forwarder logic itself (the `implementation`
/// address) is forwarded to the treasury by the same two callers
/// (sweepImplementation, sweepImplementationNative).
contract RoyalDepositFactory {
    /// @notice Shared forwarder logic used by every clone.
    address public immutable implementation;
    /// @notice Casino wallet that receives every sweep.
    address public immutable treasury;
    /// @notice The casino server's gas payer: besides the treasury, the only caller of sweep and sweepNative.
    address public sweeper;

    event Swept(bytes32 indexed salt, address indexed depositAddress, address indexed token, uint256 amount);
    event DepositAddressDeployed(bytes32 indexed salt, address indexed depositAddress);
    /// @notice The sweeper changed; at deployment previousSweeper is the zero address.
    event SweeperChanged(address indexed previousSweeper, address indexed newSweeper);

    error CloneDeploymentFailed(bytes32 salt);
    error ZeroSweeper();
    error NotSweeperOrTreasury(address caller);
    error NotTreasury(address caller);

    constructor(address treasury_, address sweeper_) {
        if (sweeper_ == address(0)) revert ZeroSweeper();
        // The first contract this factory creates, at its contract nonce 1: the server derives player addresses from that
        // address. The forwarder refuses a zero treasury and records this factory as its only caller.
        RoyalDepositForwarder logic = new RoyalDepositForwarder(treasury_);
        implementation = address(logic);
        treasury = treasury_;
        sweeper = sweeper_;
        emit SweeperChanged(address(0), sweeper_);
    }

    modifier onlySweeperOrTreasury() {
        if (msg.sender != sweeper && msg.sender != treasury) revert NotSweeperOrTreasury(msg.sender);
        _;
    }

    /// @notice Replace the sweeper, for a lost or replaced server key. Treasury only; the money still goes to the treasury.
    function setSweeper(address newSweeper) external {
        if (msg.sender != treasury) revert NotTreasury(msg.sender);
        if (newSweeper == address(0)) revert ZeroSweeper();
        emit SweeperChanged(sweeper, newSweeper);
        sweeper = newSweeper;
    }

    /// @notice Deposit address for `salt`, whether deployed or not.
    function depositAddress(bytes32 salt) public view returns (address) {
        bytes32 digest = keccak256(abi.encodePacked(bytes1(0xff), address(this), salt, keccak256(_cloneCode())));
        return address(uint160(uint256(digest)));
    }

    /// @notice Forward the whole balance of `token` from every listed deposit address. Sweeper or treasury only.
    function sweep(bytes32[] calldata salts, address token) external onlySweeperOrTreasury {
        for (uint256 i = 0; i < salts.length; ++i) {
            address payable target = _deployed(salts[i]);
            uint256 amount = RoyalDepositForwarder(target).sweep(token);
            if (amount != 0) emit Swept(salts[i], target, token, amount);
        }
    }

    /// @notice Forward the whole native-coin balance from every listed deposit address. Sweeper or treasury only.
    function sweepNative(bytes32[] calldata salts) external onlySweeperOrTreasury {
        for (uint256 i = 0; i < salts.length; ++i) {
            address payable target = _deployed(salts[i]);
            uint256 amount = RoyalDepositForwarder(target).sweepNative();
            if (amount != 0) emit Swept(salts[i], target, address(0), amount);
        }
    }

    /// @notice Forward the whole balance of `token` held by the forwarder logic itself (sent there by mistake). Sweeper or treasury only.
    /// @dev Swept names salt zero and the logic address: a deposit address is always a clone, never the logic.
    function sweepImplementation(address token) external onlySweeperOrTreasury {
        uint256 amount = RoyalDepositForwarder(payable(implementation)).sweep(token);
        if (amount != 0) emit Swept(bytes32(0), implementation, token, amount);
    }

    /// @notice Forward the whole native-coin balance of the forwarder logic itself. Sweeper or treasury only.
    function sweepImplementationNative() external onlySweeperOrTreasury {
        uint256 amount = RoyalDepositForwarder(payable(implementation)).sweepNative();
        if (amount != 0) emit Swept(bytes32(0), implementation, address(0), amount);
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
