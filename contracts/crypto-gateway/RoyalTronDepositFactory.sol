// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.39;

import {RoyalTronDepositForwarder} from "./RoyalTronDepositForwarder.sol";

/// @title Deterministic player deposit addresses on TRON.
/// @notice A player's deposit address is known before anything is deployed: it is the CREATE2 address of a minimal clone (EIP-1167) of
/// the forwarder. TRON derives CREATE2 addresses with the prefix 0x41 where Ethereum has 0xff, and the address of a contract made with
/// CREATE there depends on the transaction, so the forwarder logic is made with CREATE2 too and every address follows from this factory's.
/// Every sweep pays the immutable treasury. There is no owner, no upgrade path and no other privileged function.
/// @dev TRON counts no transactions of an account, so nothing there stops two copies of one work from running. The factory counts for the
/// sweeper: every sweep names the next number and uses it up, whether the money moved or not (Refused), and any other number is reverted.
contract RoyalTronDepositFactory {
    /// @notice Shared forwarder logic used by every clone.
    address public immutable implementation;
    /// @notice Casino wallet that receives every sweep.
    address public immutable treasury;
    /// @notice The casino server's gas payer, the only caller of sweep.
    address public sweeper;
    /// @notice The number the next sweep must name.
    uint64 public sequence;

    event Swept(bytes32 indexed salt, address indexed depositAddress, address indexed token, uint256 amount);
    event DepositAddressDeployed(bytes32 indexed salt, address indexed depositAddress);
    /// @notice The sweeper changed; at deployment previousSweeper is the zero address.
    event SweeperChanged(address indexed previousSweeper, address indexed newSweeper);
    /// @notice The sweep of this number moved nothing: one of its addresses could not be forwarded.
    event Refused(uint64 indexed number);

    error CloneDeploymentFailed(bytes32 salt);
    error ZeroSweeper();
    error NotSweeper(address caller);
    error NotSweeperOrTreasury(address caller);
    error NotTreasury(address caller);
    error WrongNumber(uint64 expected);

    constructor(address treasury_, address sweeper_) {
        if (sweeper_ == address(0)) revert ZeroSweeper();
        implementation = address(new RoyalTronDepositForwarder{salt: bytes32(0)}(treasury_));
        treasury = treasury_;
        sweeper = sweeper_;
        emit SweeperChanged(address(0), sweeper_);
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
        bytes32 digest = keccak256(abi.encodePacked(bytes1(0x41), address(this), salt, keccak256(_cloneCode())));
        return address(uint160(uint256(digest)));
    }

    /// @notice Forward the whole balance of `token` from every listed deposit address, all or none. Sweeper only, by the next number.
    /// @return done False when an address refused: nothing moved, the number is used up.
    function sweep(uint64 number, bytes32[] calldata salts, address token) external returns (bool done) {
        if (msg.sender != sweeper) revert NotSweeper(msg.sender);
        if (number != sequence) revert WrongNumber(sequence);
        sequence = number + 1;
        (done, ) = address(this).call(abi.encodeCall(this.forward, (salts, token)));
        if (!done) emit Refused(number);
    }

    /// @notice The same without a number, for the treasury (the owners' order) and for this contract itself.
    function forward(bytes32[] calldata salts, address token) external {
        if (msg.sender != address(this) && msg.sender != treasury) revert NotTreasury(msg.sender);
        for (uint256 i = 0; i < salts.length; ++i) {
            address payable target = _deployed(salts[i]);
            uint256 amount = RoyalTronDepositForwarder(target).sweep(token);
            if (amount != 0) emit Swept(salts[i], target, token, amount);
        }
    }

    /// @notice Forward the whole native-coin balance from every listed deposit address. Sweeper or treasury only.
    function sweepNative(bytes32[] calldata salts) external {
        _sweeperOrTreasury();
        for (uint256 i = 0; i < salts.length; ++i) {
            address payable target = _deployed(salts[i]);
            uint256 amount = RoyalTronDepositForwarder(target).sweepNative();
            if (amount != 0) emit Swept(salts[i], target, address(0), amount);
        }
    }

    /// @notice Forward the whole balance of `token` held by the forwarder logic itself (sent there by mistake). Sweeper or treasury only.
    function sweepImplementation(address token) external {
        _sweeperOrTreasury();
        uint256 amount = RoyalTronDepositForwarder(payable(implementation)).sweep(token);
        if (amount != 0) emit Swept(bytes32(0), implementation, token, amount);
    }

    function _sweeperOrTreasury() private view {
        if (msg.sender != sweeper && msg.sender != treasury) revert NotSweeperOrTreasury(msg.sender);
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
