// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.39;

// transfer is declared without an answer: USDT on TRON answers false to a transfer it has made, so only the balance proves one.
interface IVaultToken {
    function transfer(address recipient, uint256 amount) external;
    function balanceOf(address account) external view returns (uint256);
}

/// The casino wallet on TRON: it holds the players' USDT. There is no official Safe on TRON, so this contract does the work the Safe and
/// RoyalSafePayoutModule do on the other networks, with the same two rights and nothing in between.
/// The owners (keys on phones, `threshold` of them together) order anything: they sign an order off chain, free of charge, and anybody may
/// carry it to the network. The order for money names the recipient the way TRON wallets write it and the amount in dollars and cents, so
/// the phone shows what is being signed.
/// The payer (the payment service's key) pays players within the limits and may pause, nothing else. The owners change the limits and
/// resume after the delay, cancel a scheduled change, pause and name a new payer at once.
/// TRON counts no transactions of an account, so the vault counts for the payer: every payment names the next number and uses it up,
/// whether it was paid (Paid) or not (Refused); any other number is reverted. One number can therefore never pay twice.
/// Every amount and limit is in the token's own units (six decimals for USDT).
contract RoyalTronVault {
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
    /// One storage slot, written once per payment: a new slot costs TRON four times what a used one does.
    struct Desk { address payer; uint64 sequence; uint16 cursor; bool paused; }
    struct Tally { uint256 player; uint256 casino; uint256 times; uint256 count; bool included; }

    /// Payments remembered. Full of payments younger than a day, the vault pays no more until the oldest of them is a day old.
    uint256 public constant LEDGER = 200;
    uint256 private constant HALF_N = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0;
    bytes32 private constant DOMAIN = keccak256("EIP712Domain(string name,string version,address verifyingContract,bytes32 salt)");
    bytes32 private constant WITHDRAWAL = keccak256("Withdrawal(string recipient,uint256 dollars,uint256 cents,uint256 number,uint256 deadline)");
    bytes32 private constant ORDER = keccak256("Order(address target,uint256 value,bytes data,uint256 number,uint256 deadline)");

    IVaultToken public immutable token;
    uint64 public immutable delay;
    Desk private desk;
    Limits public limits;
    Limits public pending;
    uint64 public applyAfter;
    uint64 public epoch;
    bool public resumePending;
    /// The number the owners' next order must name.
    uint256 public orders;
    uint256 public threshold;
    address[] private owners;
    mapping(address => bool) public isOwner;
    /// Each a payment in one word: its time (the lowest 40 bits), amount (88), player and id (64 each). The last two are the first eight bytes
    /// of their hashes: a coincidence could only refuse a payment, never make one. Every payment reads the whole last day, so the words are
    /// taken apart by hand: read as structs, a busy day would cost more energy than the transfer itself.
    uint256[LEDGER] private recent;
    bool private transient entered;

    event Paused(uint64 epoch, address by);
    event Scheduled(uint64 applyAfter, bool resume, Limits next);
    event Cancelled();
    event Applied(uint64 epoch, bool paused, Limits next);
    event PayerChanged(address previous, address next);
    event OwnersChanged(address[] owners, uint256 threshold);
    event Paid(bytes32 indexed id, bytes32 indexed player, uint64 indexed number, address recipient, uint128 amount);
    event Refused(bytes32 indexed id, uint64 indexed number);
    event Withdrawn(uint256 indexed number, address indexed recipient, uint256 amount);
    event Ordered(uint256 indexed number, address indexed target, uint256 value, bytes data);

    constructor(IVaultToken coin, address worker, uint64 wait, Limits memory initial, address[] memory holders, uint256 needed) {
        // TRON and its test network Nile. Only the constructor asks, so a vault never starts anywhere else.
        require(block.chainid == 728126428 || block.chainid == 3448148188);
        require(address(coin).code.length > 0 && wait > 0);
        token = coin;
        delay = wait;
        checkLimits(initial);
        limits = initial;
        name(holders, needed);
        require(!isOwner[worker] && allowed(worker, address(coin)));
        desk.payer = worker;
        emit PayerChanged(address(0), worker);
    }

    /// The network coin sent to a deposit address by mistake is forwarded here; the owners take it out with an order.
    receive() external payable {}

    // ------------------------------------------------------------------ what everybody may read

    function payer() external view returns (address) { return desk.payer; }
    function sequence() external view returns (uint64) { return desk.sequence; }
    function paused() external view returns (bool) { return desk.paused; }
    function getOwners() external view returns (address[] memory) { return owners; }

    /// What a payment to `player` may be now. included: the payment `inFlight` was made within the last day.
    function quote(bytes32 player, bytes32 inFlight) external view returns (Capacity memory q) {
        require(player != 0);
        q = capacity(desk, player, inFlight, token.balanceOf(address(this)));
    }

    /// The digest the owners sign for money to `recipient`, by the next number.
    function withdrawalDigest(address recipient, uint256 dollars, uint256 cents, uint256 deadline) public view returns (bytes32) {
        return digest(keccak256(abi.encode(WITHDRAWAL, keccak256(bytes(tronAddress(recipient))), dollars, cents, orders, deadline)));
    }

    /// The digest the owners sign for any other order, by the next number.
    function orderDigest(address target, uint256 value, bytes calldata data, uint256 deadline) public view returns (bytes32) {
        return digest(keccak256(abi.encode(ORDER, target, value, keccak256(data), orders, deadline)));
    }

    /// The address the way TRON wallets write it: base58 of 0x41, the address and four bytes of its double SHA-256.
    function tronAddress(address account) public pure returns (string memory) {
        bytes21 body = bytes21(abi.encodePacked(bytes1(0x41), account));
        uint256 value = uint256(uint168(body)) << 32 | uint32(bytes4(sha256(abi.encodePacked(sha256(abi.encodePacked(body))))));
        bytes memory alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
        // The first byte is never zero, so there are always 34 digits.
        bytes memory text = new bytes(34);
        for (uint256 i = 34; i > 0; value /= 58) text[--i] = alphabet[value % 58];
        return string(text);
    }

    // ------------------------------------------------------------------ the payer

    /// One payment, by the payer only, within the limits. id and player are hashes chosen by the payment service, never raw identifiers.
    /// False: nothing was paid and the number is used up, so no late copy of this call can ever run.
    function pay(uint64 number, bytes32 id, bytes32 player, address recipient, uint128 amount, uint64 deadline) external returns (bool done) {
        Desk memory d = desk;
        require(!entered && msg.sender == d.payer && number == d.sequence);
        entered = true;
        done = block.timestamp <= deadline && id != 0 && player != 0 && allowed(recipient, address(token)) && recipient != d.payer
            && send(d, id, player, recipient, amount);
        if (done) {
            // The amount fits its 88 bits: casinoDay, the largest limit, does (checkLimits).
            recent[d.cursor] = uint256(uint40(block.timestamp)) | uint256(amount) << 40 | uint256(tag(player)) << 128 | uint256(tag(id)) << 192;
            d.cursor = uint16((d.cursor + 1) % LEDGER);
            emit Paid(id, player, number, recipient, amount);
        } else {
            emit Refused(id, number);
        }
        d.sequence = number + 1;
        desk = d;
        entered = false;
    }

    /// Uses up a number without paying: the payment service cancels a payment that got stuck before it reached a block.
    function skip(uint64 number) external {
        require(!entered && msg.sender == desk.payer && number == desk.sequence);
        desk.sequence = number + 1;
        emit Refused(0, number);
    }

    function send(Desk memory d, bytes32 id, bytes32 player, address recipient, uint128 amount) private returns (bool ok) {
        uint256 held = token.balanceOf(address(this));
        Capacity memory q = capacity(d, player, id, held);
        if (q.included || q.slots == 0 || amount < q.minimum || amount > q.maximum) return false;
        if (amount > q.playerLeft || amount > q.casinoLeft || amount > q.surplus) return false;
        ok = move(recipient, amount, held);
    }

    /// False: the token refused. A token that took or gave another amount (USDT can start to keep a fee) undoes the whole call.
    function move(address recipient, uint256 amount, uint256 held) private returns (bool ok) {
        uint256 had = token.balanceOf(recipient);
        (ok, ) = address(token).call(abi.encodeCall(IVaultToken.transfer, (recipient, amount)));
        if (ok) require(token.balanceOf(address(this)) == held - amount && token.balanceOf(recipient) == had + amount);
    }

    // ------------------------------------------------------------------ the owners

    /// Money of the casino to `recipient`, by the owners' signatures. Whoever sends this pays the fee and decides nothing.
    function withdraw(address recipient, uint256 dollars, uint256 cents, uint256 deadline, bytes calldata signatures) external {
        require(!entered && cents < 100 && dollars < 1e12 && allowed(recipient, address(token)));
        uint256 amount = dollars * 1e6 + cents * 1e4;
        require(amount > 0);
        check(withdrawalDigest(recipient, dollars, cents, deadline), deadline, signatures);
        entered = true;
        uint256 number = orders++;
        require(move(recipient, amount, token.balanceOf(address(this))));
        entered = false;
        emit Withdrawn(number, recipient, amount);
    }

    /// Any other order of the owners: a call from the vault. Its own settings below take calls from the vault itself only.
    function order(address target, uint256 value, bytes calldata data, uint256 deadline, bytes calldata signatures)
        external returns (bytes memory result)
    {
        require(!entered);
        check(orderDigest(target, value, data, deadline), deadline, signatures);
        uint256 number = orders++;
        bool ok;
        (ok, result) = target.call{value: value}(data);
        require(ok);
        emit Ordered(number, target, value, data);
    }

    modifier onlyVault() {
        require(msg.sender == address(this));
        _;
    }

    /// Immediate: the old payer can no longer pay or pause from the next transaction on.
    function setPayer(address next) external onlyVault {
        require(!isOwner[next] && allowed(next, address(token)));
        emit PayerChanged(desk.payer, next);
        desk.payer = next;
    }

    function setOwners(address[] calldata next, uint256 needed) external onlyVault {
        for (uint256 i = 0; i < owners.length; ++i) delete isOwner[owners[i]];
        name(next, needed);
        require(!isOwner[desk.payer]);
    }

    /// The emergency stop, by the owners or by the payer. Only the owners resume, through schedule and the delay. A pause by the owners
    /// drops a scheduled change, also when the payer has paused already; one by the payer keeps it, so whoever holds the payer's key can
    /// never erase what the owners scheduled.
    function pause() external {
        require(msg.sender == address(this) || msg.sender == desk.payer);
        require(msg.sender == address(this) || !desk.paused);
        desk.paused = true;
        ++epoch;
        if (msg.sender == address(this)) clear();
        emit Paused(epoch, msg.sender);
    }

    function schedule(Limits calldata next, bool resume) external onlyVault {
        checkLimits(next);
        require(!resume || desk.paused);
        pending = next;
        resumePending = resume;
        applyAfter = uint64(block.timestamp) + delay;
        emit Scheduled(applyAfter, resume, next);
    }

    function cancel() external onlyVault {
        require(applyAfter != 0);
        clear();
        emit Cancelled();
    }

    function applyPending() external onlyVault {
        require(applyAfter != 0 && block.timestamp >= applyAfter);
        limits = pending;
        if (resumePending) desk.paused = false;
        ++epoch;
        clear();
        emit Applied(epoch, desk.paused, limits);
    }

    // ------------------------------------------------------------------ inside

    function clear() private {
        delete pending;
        delete applyAfter;
        delete resumePending;
    }

    function checkLimits(Limits memory next) private pure {
        require(next.minimum > 0 && next.minimum <= next.maximum);
        // casinoDay is the largest of them, and a payment is kept in 88 bits.
        require(next.maximum <= next.playerDay && next.playerDay <= next.casinoDay && next.casinoDay <= type(uint88).max);
        require(next.reserve > 0 && next.withdrawals > 0);
        require(next.singleBps > 0 && next.singleBps <= next.playerBps);
        require(next.playerBps <= next.casinoBps && next.casinoBps <= 10_000);
    }

    // Neither the payer nor a recipient may be the zero address, the token or the vault. An owner may be paid; the payer is never one.
    function allowed(address account, address coin) private view returns (bool) {
        return account != address(0) && account != coin && account != address(this);
    }

    function name(address[] memory next, uint256 needed) private {
        require(needed > 0 && needed <= next.length && next.length <= 10);
        for (uint256 i = 0; i < next.length; ++i) {
            // A contract has no key to sign with: as an owner it would lock the money for good.
            require(next[i].code.length == 0);
            require(next[i] != address(0) && next[i] != address(this) && next[i] != address(token) && !isOwner[next[i]]);
            isOwner[next[i]] = true;
        }
        owners = next;
        threshold = needed;
        emit OwnersChanged(next, needed);
    }

    function digest(bytes32 content) private view returns (bytes32) {
        bytes32 domain = keccak256(abi.encode(DOMAIN, keccak256("Royal TRON vault"), keccak256("1"), address(this), bytes32(block.chainid)));
        return keccak256(abi.encodePacked(hex"1901", domain, content));
    }

    // 65 bytes (r, s, v) from each of `threshold` different owners, in ascending order of their addresses.
    function check(bytes32 signed, uint256 deadline, bytes calldata signatures) private view {
        uint256 needed = threshold;
        require(block.timestamp <= deadline && signatures.length == needed * 65);
        address last;
        for (uint256 i = 0; i < needed; ++i) {
            bytes calldata one = signatures[i * 65:i * 65 + 65];
            bytes32 s = bytes32(one[32:64]);
            require(uint256(s) <= HALF_N);
            address signer = ecrecover(signed, uint8(one[64]), bytes32(one[:32]), s);
            require(signer > last && isOwner[signer]);
            last = signer;
        }
    }

    function tag(bytes32 key) private pure returns (uint64) { return uint64(bytes8(key)); }

    // The payments of the last 24 hours, newest first.
    function tally(uint256 cursor, uint64 player, uint64 id) private view returns (Tally memory t) {
        uint256 casino;
        uint256 count;
        // No sum here can overflow: 200 amounts of 88 bits, and an index within the ledger.
        unchecked {
            for (; count < LEDGER; ++count) {
                cursor = (cursor == 0 ? LEDGER : cursor) - 1;
                uint256 p = recent[cursor];
                if (p == 0 || uint256(uint40(p)) + 1 days <= block.timestamp) break;
                uint256 amount = uint88(p >> 40);
                casino += amount;
                if (uint64(p >> 128) == player) { t.player += amount; ++t.times; }
                if (uint64(p >> 192) == id) t.included = true;
            }
        }
        t.casino = casino;
        t.count = count;
    }

    function remaining(uint256 cap, uint256 taken) private pure returns (uint256) {
        return cap > taken ? cap - taken : 0;
    }

    function capAt(uint256 balance, uint16 bps, uint128 ceiling) private pure returns (uint256) {
        // Split before multiplying so that no amount can overflow here.
        uint256 scaled = balance / 10_000 * bps + (balance % 10_000) * bps / 10_000;
        return scaled < ceiling ? scaled : ceiling;
    }

    function capacity(Desk memory d, bytes32 player, bytes32 id, uint256 balance) private view returns (Capacity memory q) {
        Limits memory policy = limits;
        Tally memory t = tally(d.cursor, tag(player), tag(id));
        // The shares are of the money of the day, as in RoyalSafePayoutModule: what the vault holds and what it paid within 24 hours.
        uint256 base = balance + t.casino;
        q.minimum = policy.minimum;
        q.maximum = capAt(base, policy.singleBps, policy.maximum);
        q.playerDay = capAt(base, policy.playerBps, policy.playerDay);
        q.casinoDay = capAt(base, policy.casinoBps, policy.casinoDay);
        q.playerLeft = remaining(q.playerDay, t.player);
        q.casinoLeft = remaining(q.casinoDay, t.casino);
        // Paid money has already left the vault. Subtract the reserve only from the current balance.
        q.surplus = d.paused ? 0 : remaining(balance, policy.reserve);
        q.slots = t.count == LEDGER ? 0 : remaining(policy.withdrawals, t.times);
        q.included = t.included;
    }
}
