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

/// USDT with Tether's optional fee turned on: the recipient gets less than was sent. Classic USDT on Ethereum has this switch, now at zero.
contract TestFeeToken {
    mapping(address => uint256) public balanceOf;
    uint256 public fee;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function setFee(uint256 value) external {
        fee = value;
    }

    function transfer(address to, uint256 amount) external {
        require(balanceOf[msg.sender] >= amount, "balance");
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount - fee;
        balanceOf[address(this)] += fee;
    }
}

/// Token that answers a transfer with something that is neither nothing nor true, and moves the money all the same.
contract TestOddAnswerToken {
    mapping(address => uint256) public balanceOf;
    bytes private answer;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function setAnswer(bytes calldata value) external {
        answer = value;
    }

    function transfer(address to, uint256 amount) external {
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        bytes memory value = answer;
        assembly {
            return(add(value, 0x20), mload(value))
        }
    }
}
