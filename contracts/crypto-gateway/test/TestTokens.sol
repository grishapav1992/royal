// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.39;

/// Test-only tokens. Never deployed outside the local test EVM.

/// Standard token that returns true, with an issuer blacklist like USDC/EURC.
contract TestStableToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => bool) public blacklisted;

    event Transfer(address indexed from, address indexed to, uint256 value);

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
        emit Transfer(address(0), to, amount);
    }

    function setBlacklisted(address account, bool value) external {
        blacklisted[account] = value;
    }

    /// Circle's view (USDC, EURC), read by payouts before approval.
    function isBlacklisted(address account) external view returns (bool) {
        return blacklisted[account];
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        require(!blacklisted[msg.sender] && !blacklisted[to], "blacklisted");
        require(balanceOf[msg.sender] >= amount, "balance");
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        emit Transfer(msg.sender, to, amount);
        return true;
    }
}

/// Token whose transfer returns nothing, like classic USDT on Ethereum, with Tether's blacklist view.
contract TestNoReturnToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => bool) public isBlackListed;

    event Transfer(address indexed from, address indexed to, uint256 value);

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
        emit Transfer(address(0), to, amount);
    }

    function addBlackList(address account) external {
        isBlackListed[account] = true;
    }

    function transfer(address to, uint256 amount) external {
        require(!isBlackListed[msg.sender], "blacklisted");
        require(balanceOf[msg.sender] >= amount, "balance");
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        emit Transfer(msg.sender, to, amount);
    }
}

/// Token whose transfer returns false instead of reverting.
contract TestFalseToken {
    mapping(address => uint256) public balanceOf;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function transfer(address, uint256) external pure returns (bool) {
        return false;
    }
}
