// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.39;

interface ITestSafe {
    function isOwner(address account) external view returns (bool);
    function getThreshold() external view returns (uint256);
    function execTransactionFromModuleReturnData(address target, uint256 value, bytes calldata data, uint8 operation)
        external returns (bool success, bytes memory result);
}

interface ITestUsdc {
    function transfer(address recipient, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
}

/// Local test of the Base Sepolia payout path. No production deployment.
/// The relay pays gas. Only a separate owner can sign the exact payment or change the policy.
contract RoyalSafePayoutModule {
    struct Limits { uint128 minimum; uint128 maximum; uint128 playerDay; uint128 casinoDay; }
    struct Entry { uint64 timestamp; uint192 total; }

    ITestSafe public immutable safe;
    ITestUsdc public immutable usdc;
    address public immutable owner;
    address public immutable relay;
    uint64 public immutable delay;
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
    bytes32 private constant TYPE_HASH = keccak256(
        "Withdrawal(bytes32 id,bytes32 player,address recipient,uint128 amount,uint64 deadline,uint64 epoch)"
    );
    bytes32 private constant DOMAIN_TYPE = keccak256(
        "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
    );

    event Paused(uint64 epoch);
    event Scheduled(uint64 applyAfter, bool resume, Limits next);
    event Cancelled();
    event Applied(uint64 epoch, bool paused, Limits next);
    event Paid(bytes32 indexed id, bytes32 indexed player, address recipient, uint128 amount);

    constructor(ITestSafe wallet, ITestUsdc token, address device, address worker, uint64 wait, Limits memory initial) {
        require(block.chainid == 84532 && address(wallet).code.length > 0 && address(token).code.length > 0);
        require(device != address(0) && worker != address(0) && worker != device && worker != address(wallet));
        require(wallet.isOwner(device) && wallet.getThreshold() == 1 && !wallet.isOwner(worker) && wait > 0);
        safe = wallet;
        usdc = token;
        owner = device;
        relay = worker;
        delay = wait;
        checkLimits(initial);
        limits = initial;
    }

    modifier onlyDevice() {
        require(msg.sender == owner && safe.isOwner(owner) && safe.getThreshold() == 1);
        _;
    }

    function checkLimits(Limits memory next) private pure {
        require(next.minimum > 0 && next.minimum <= next.maximum);
        require(next.maximum <= next.playerDay && next.playerDay <= next.casinoDay);
    }

    function pause() external onlyDevice {
        require(!paused);
        paused = true;
        ++epoch;
        clear();
        emit Paused(epoch);
    }

    function schedule(Limits calldata next, bool resume) external onlyDevice {
        checkLimits(next);
        require(!resume || paused);
        pending = next;
        resumePending = resume;
        applyAfter = uint64(block.timestamp) + delay;
        emit Scheduled(applyAfter, resume, next);
    }

    function cancel() external onlyDevice {
        require(applyAfter != 0);
        clear();
        emit Cancelled();
    }

    function applyPending() external onlyDevice {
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
    function spent(bytes32 key) public view returns (uint256) {
        Entry[] storage entries = history[key];
        uint256 low;
        uint256 high = entries.length;
        if (high == 0) return 0;
        uint256 total = entries[high - 1].total;
        while (low < high) {
            uint256 mid = (low + high) / 2;
            if (uint256(entries[mid].timestamp) + 1 days <= block.timestamp) low = mid + 1;
            else high = mid;
        }
        return low == 0 ? total : total - entries[low - 1].total;
    }

    function record(bytes32 key, uint128 amount, uint128 cap) private {
        require(spent(key) + amount <= cap);
        Entry[] storage entries = history[key];
        uint192 total = entries.length == 0 ? 0 : entries[entries.length - 1].total;
        entries.push(Entry(uint64(block.timestamp), total + amount));
    }

    function digest(bytes32 id, bytes32 player, address recipient, uint128 amount, uint64 deadline)
        public view returns (bytes32) {
        bytes32 domain = keccak256(abi.encode(DOMAIN_TYPE, keccak256("Royal Test Safe"), keccak256("1"), block.chainid, address(this)));
        bytes32 payment = keccak256(abi.encode(TYPE_HASH, id, player, recipient, amount, deadline, epoch));
        return keccak256(abi.encodePacked(hex"1901", domain, payment));
    }

    function pay(bytes32 id, bytes32 player, address recipient, uint128 amount, uint64 deadline,
        uint8 v, bytes32 r, bytes32 s) external {
        require(!entered && !paused && msg.sender == relay && block.timestamp <= deadline);
        require(id != 0 && player != 0 && !used[id] && recipient != address(0));
        require(recipient != address(usdc) && recipient != address(safe) && recipient != address(this) && recipient != relay);
        require(amount >= limits.minimum && amount <= limits.maximum);
        require(uint256(s) <= 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0);
        require(ecrecover(digest(id, player, recipient, amount, deadline), v, r, s) == owner);
        require(safe.isOwner(owner) && safe.getThreshold() == 1 && !safe.isOwner(relay));
        entered = true;
        used[id] = true;
        record(player, amount, limits.playerDay);
        record(bytes32(0), amount, limits.casinoDay);
        transfer(recipient, amount);
        emit Paid(id, player, recipient, amount);
        entered = false;
    }

    function transfer(address recipient, uint128 amount) private {
        uint256 beforeSafe = usdc.balanceOf(address(safe));
        uint256 beforePlayer = usdc.balanceOf(recipient);
        (bool ok, bytes memory result) = safe.execTransactionFromModuleReturnData(
            address(usdc), 0, abi.encodeCall(ITestUsdc.transfer, (recipient, amount)), 0
        );
        require(ok && result.length == 32 && abi.decode(result, (bool)));
        require(usdc.balanceOf(address(safe)) + amount == beforeSafe);
        require(usdc.balanceOf(recipient) == beforePlayer + amount);
    }
}
