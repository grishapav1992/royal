// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.39;

/// Worthless coin that stands in for USDT where the launch is rehearsed on a public test network (scripts/crypto-gateway/launch-networks.ts).
/// Anyone may mint it. Its build is kept in scripts/crypto-gateway/rehearsal-usdt.json: a change here gives another address on every network.
contract RehearsalUsdt {
    string public constant name = "Test USDT (no value)";
    string public constant symbol = "tUSDT";
    uint8 public decimals;
    /// transfer answers nothing, like USDT on Ethereum.
    bool public silent;
    mapping(address => uint256) public balanceOf;
    /// The views Tether's coins have: isBlackListed on Ethereum, isBlocked on the other networks.
    mapping(address => bool) public isBlackListed;

    event Transfer(address indexed from, address indexed to, uint256 value);

    constructor(uint8 digits, bool answersNothing) {
        decimals = digits;
        silent = answersNothing;
    }

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
        emit Transfer(address(0), to, amount);
    }

    /// Everyone blocks only themselves, so nobody can spoil the rehearsal of another.
    function blockMyself(bool value) external {
        isBlackListed[msg.sender] = value;
    }

    function isBlocked(address account) external view returns (bool) {
        return isBlackListed[account];
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        require(!isBlackListed[msg.sender], "blocked");
        require(balanceOf[msg.sender] >= amount, "balance");
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        emit Transfer(msg.sender, to, amount);
        if (silent) {
            assembly {
                return(0, 0)
            }
        }
        return true;
    }
}
