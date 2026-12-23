// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.39;

interface ITestReentry {
    function reenter() external;
}

/// Token that calls back into `hook` from inside a transfer: the payout module's reentrancy guard must refuse a second payment there.
contract TestReentrantToken {
    mapping(address => uint256) public balanceOf;
    address public hook;

    event Transfer(address indexed from, address indexed to, uint256 value);

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
        emit Transfer(address(0), to, amount);
    }

    function setHook(address next) external {
        hook = next;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        require(balanceOf[msg.sender] >= amount, "balance");
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        emit Transfer(msg.sender, to, amount);
        if (hook != address(0)) ITestReentry(hook).reenter();
        return true;
    }
}

/// A payer that is a contract: forwards a call to the module, and from inside the token's transfer tries `again` (a second call).
contract TestReentrantPayer {
    address public module;
    bytes public again;
    bool public tried;
    bool public reentered;

    function setModule(address next) external {
        module = next;
    }

    function setAgain(bytes calldata data) external {
        again = data;
    }

    function forward(bytes calldata data) external {
        (bool ok,) = module.call(data);
        require(ok, "refused");
    }

    function reenter() external {
        tried = true;
        (bool ok,) = module.call(again);
        reentered = ok;
    }
}
