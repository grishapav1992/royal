// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.39;

// Apart from TestTokens.sol, whose bytecode must stay the one deployed on Base Sepolia.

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

/// USDT as it is on TRON: a transfer moves the money and answers false, a blacklisted sender is refused.
contract TestTronToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => bool) public isBlackListed;
    event Transfer(address indexed from, address indexed to, uint256 value);

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
        emit Transfer(address(0), to, amount);
    }

    function setBlacklisted(address account, bool value) external {
        isBlackListed[account] = value;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        require(!isBlackListed[msg.sender]);
        require(to != address(0));
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        emit Transfer(msg.sender, to, amount);
        return false;
    }
}
