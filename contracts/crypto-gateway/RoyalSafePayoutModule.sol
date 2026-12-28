// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.39;

interface IPayoutSafe {
    function isOwner(address account) external view returns (bool);
    function execTransactionFromModuleReturnData(address target, uint256 value, bytes calldata data, uint8 operation)
        external returns (bool success, bytes memory result);
}

// transfer is declared without an answer: classic USDT on Ethereum gives none, the other tokens answer true (execute accepts both).
interface IPayoutToken {
    function transfer(address recipient, uint256 amount) external;
    function balanceOf(address account) external view returns (uint256);
}

/// Player payouts in one dollar token (USDC or USDT) from a Safe 1.5.0 within limits, only on the chains of supported(). Version 4: version 2
/// paid USDC on Base alone (owner decision of 17.12.2026), version 3 also USDT on six more networks (owner decision of 25.12.2026), this one
/// takes the shares of the limits of the money of the whole day (owner decision of 28.12.2026).
/// Every amount and limit is in the token's own units: 6 decimals in most networks, 18 for USDT on BNB Chain.
/// Roles. The payer is the payment service's key (Turnkey, a key file in tests): it calls pay within the limits and may pause, nothing
/// else. The Safe itself, that is a Safe transaction of its owners with the Safe's own threshold, changes the limits and resumes after the
/// delay, cancels a scheduled change, pauses and names a new payer at once. Nobody else calls anything that changes state.
contract RoyalSafePayoutModule {
    struct Limits {
        uint128 minimum;
        uint128 maximum;
        uint128 playerDay;
        uint128 casinoDay;
        uint128 reserve;
        uint16 withdrawals;
        uint16 singleBps;
        uint16 playerBps;
        uint16 casinoBps;
    }
    struct Capacity {
        uint256 minimum;
        uint256 maximum;
        uint256 playerDay;
        uint256 casinoDay;
        uint256 playerLeft;
        uint256 casinoLeft;
        uint256 surplus;
        uint256 slots;
        bool included;
    }
    struct Entry { uint64 timestamp; uint192 total; }

    IPayoutSafe public immutable safe;
    IPayoutToken public immutable token;
    uint64 public immutable delay;
    address public payer;
    Limits public limits;
    Limits public pending;
    uint64 public applyAfter;
    uint64 public epoch;
    bool public paused;
    bool public resumePending;
    bool private entered;
    mapping(bytes32 => bool) public used;
    // The zero key is the global history. Each entry is one storage slot.
    mapping(bytes32 => Entry[]) private history;

    event Paused(uint64 epoch, address by);
    event Scheduled(uint64 applyAfter, bool resume, Limits next);
    event Cancelled();
    event Applied(uint64 epoch, bool paused, Limits next);
    event PayerChanged(address previous, address next);
    event Paid(bytes32 indexed id, bytes32 indexed player, address recipient, uint128 amount);

    constructor(IPayoutSafe wallet, IPayoutToken coin, address worker, uint64 wait, Limits memory initial) {
        require(supported(block.chainid));
        require(address(wallet).code.length > 0 && address(coin).code.length > 0);
        require(address(wallet) != address(coin) && wait > 0);
        checkLimits(initial);
        checkPayer(wallet, address(coin), worker);
        safe = wallet;
        token = coin;
        delay = wait;
        limits = initial;
        payer = worker;
        emit PayerChanged(address(0), worker);
    }

    // The chains the owner chose and their test networks. Only the constructor asks, so a module never starts anywhere else.
    function supported(uint256 id) private pure returns (bool) {
        // Ethereum, Optimism, BNB Chain, Polygon, Base, Arbitrum, Avalanche.
        if (id == 1 || id == 10 || id == 56 || id == 137 || id == 8453 || id == 42161 || id == 43114) return true;
        // Ethereum Sepolia, OP Sepolia, BNB testnet, Polygon Amoy, Base Sepolia, Arbitrum Sepolia, Avalanche Fuji.
        return id == 11155111 || id == 11155420 || id == 97 || id == 80002 || id == 84532 || id == 421614 || id == 43113;
    }

    modifier onlySafe() {
        require(msg.sender == address(safe));
        _;
    }

    function checkLimits(Limits memory next) private pure {
        require(next.minimum > 0 && next.minimum <= next.maximum);
        require(next.maximum <= next.playerDay && next.playerDay <= next.casinoDay);
        require(next.reserve > 0 && next.withdrawals > 0);
        require(next.singleBps > 0 && next.singleBps <= next.playerBps);
        require(next.playerBps <= next.casinoBps && next.casinoBps <= 10_000);
    }

    // The payer pays gas and holds no Safe rights: never zero, the Safe, this module, the token or an owner of the Safe.
    function checkPayer(IPayoutSafe wallet, address coin, address next) private view {
        require(next != address(0) && next != address(wallet) && next != address(this) && next != coin);
        require(!wallet.isOwner(next));
    }

    /// Immediate: the old payer can no longer pay or pause from the next transaction on.
    function setPayer(address next) external onlySafe {
        checkPayer(safe, address(token), next);
        emit PayerChanged(payer, next);
        payer = next;
    }

    /// The emergency stop, by the Safe or by the payer. Only the Safe resumes, through schedule and the delay. A pause by the Safe drops
    /// a scheduled change; one by the payer keeps it, so the payer (or whoever holds its key) can never erase what the Safe scheduled.
    function pause() external {
        require(msg.sender == address(safe) || msg.sender == payer);
        require(!paused);
        paused = true;
        ++epoch;
        if (msg.sender == address(safe)) clear();
        emit Paused(epoch, msg.sender);
    }

    function schedule(Limits calldata next, bool resume) external onlySafe {
        checkLimits(next);
        require(!resume || paused);
        pending = next;
        resumePending = resume;
        applyAfter = uint64(block.timestamp) + delay;
        emit Scheduled(applyAfter, resume, next);
    }

    function cancel() external onlySafe {
        require(applyAfter != 0);
        clear();
        emit Cancelled();
    }

    function applyPending() external onlySafe {
        require(applyAfter != 0 && block.timestamp >= applyAfter);
        limits = pending;
        if (resumePending) paused = false;
        ++epoch;
        clear();
        emit Applied(epoch, paused, limits);
    }

    function clear() private {
        delete pending;
        delete applyAfter;
        delete resumePending;
    }

    // Prefix sums and an upper bound search keep the cost logarithmic even after a long pause.
    function window(bytes32 key) private view returns (uint256 sum, uint256 count) {
        Entry[] storage entries = history[key];
        uint256 low;
        uint256 high = entries.length;
        if (high == 0) return (0, 0);
        uint256 total = entries[high - 1].total;
        while (low < high) {
            uint256 mid = (low + high) / 2;
            if (uint256(entries[mid].timestamp) + 1 days <= block.timestamp) low = mid + 1;
            else high = mid;
        }
        return (low == 0 ? total : total - entries[low - 1].total, entries.length - low);
    }

    function spent(bytes32 key) external view returns (uint256 sum) {
        (sum,) = window(key);
    }

    function remaining(uint256 cap, uint256 taken) private pure returns (uint256) {
        return cap > taken ? cap - taken : 0;
    }

    function capAt(uint256 balance, uint16 bps, uint128 ceiling) private pure returns (uint256) {
        // Split before multiplying so that no amount can overflow here.
        uint256 scaled = balance / 10_000 * bps + (balance % 10_000) * bps / 10_000;
        return scaled < ceiling ? scaled : ceiling;
    }

    function capacity(bytes32 player, uint256 balance) private view returns (Capacity memory q) {
        Limits memory policy = limits;
        (uint256 personal, uint256 count) = window(player);
        (uint256 global,) = window(bytes32(0));
        // The shares are of the money of the day: what the Safe holds and what it paid within 24 hours. A payment moves money from the one to the
        // other, so the limit of the day is the same however it is split, and a deposit raises it at once.
        uint256 base = balance + global;
        q.minimum = policy.minimum;
        q.maximum = capAt(base, policy.singleBps, policy.maximum);
        q.playerDay = capAt(base, policy.playerBps, policy.playerDay);
        q.casinoDay = capAt(base, policy.casinoBps, policy.casinoDay);
        q.playerLeft = remaining(q.playerDay, personal);
        q.casinoLeft = remaining(q.casinoDay, global);
        // Paid money has already left the Safe. Subtract the reserve only from the current balance.
        q.surplus = paused ? 0 : remaining(balance, policy.reserve);
        q.slots = remaining(policy.withdrawals, count);
    }

    // One in-flight payment per network. The cashier must not reserve it again once mined.
    function quote(bytes32 player, bytes32 inFlight) external view returns (Capacity memory q) {
        require(player != 0);
        q = capacity(player, token.balanceOf(address(safe)));
        q.included = used[inFlight];
    }

    function record(bytes32 key, uint128 amount) private {
        Entry[] storage entries = history[key];
        uint192 total = entries.length == 0 ? 0 : entries[entries.length - 1].total;
        entries.push(Entry(uint64(block.timestamp), total + amount));
    }

    /// One payout, by the payer only, within the limits. id and player are hashes chosen by the payment service, never raw identifiers.
    function pay(bytes32 id, bytes32 player, address recipient, uint128 amount, uint64 deadline) external {
        require(!entered && !paused && msg.sender == payer && block.timestamp <= deadline);
        require(id != 0 && player != 0 && !used[id] && recipient != address(0));
        require(recipient != address(token) && recipient != address(safe) && recipient != address(this) && recipient != payer);
        require(!safe.isOwner(payer));
        entered = true;
        used[id] = true;
        execute(player, recipient, amount);
        emit Paid(id, player, recipient, amount);
        entered = false;
    }

    function execute(bytes32 player, address recipient, uint128 amount) private {
        uint256 beforeSafe = token.balanceOf(address(safe));
        Capacity memory q = capacity(player, beforeSafe);
        require(q.slots > 0 && amount >= q.minimum && amount <= q.maximum);
        require(amount <= q.playerLeft && amount <= q.casinoLeft && amount <= q.surplus);
        record(player, amount);
        record(bytes32(0), amount);
        uint256 beforePlayer = token.balanceOf(recipient);
        (bool ok, bytes memory result) = safe.execTransactionFromModuleReturnData(
            address(token), 0, abi.encodeCall(IPayoutToken.transfer, (recipient, amount)), 0
        );
        // Nothing (classic USDT) or true. The balances below prove the payment: a token that keeps a fee of the transfer is refused too.
        require(ok && (result.length == 0 || (result.length == 32 && abi.decode(result, (bool)))));
        uint256 afterSafe = token.balanceOf(address(safe));
        require(afterSafe >= limits.reserve && afterSafe == beforeSafe - amount);
        require(token.balanceOf(recipient) == beforePlayer + amount);
    }
}
