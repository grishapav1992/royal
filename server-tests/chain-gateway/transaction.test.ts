import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { RLP } from '@ethereumjs/rlp';
import { createEVM } from '@ethereumjs/evm';
import { createAccount, createAddressFromString, ecrecover, privateToAddress, publicToAddress, setLengthLeft } from '@ethereumjs/util';
import solc from 'solc';
import { rlpEncode, type RlpItem } from '../../server/chain-gateway/rlp';
import {
  BALANCE_OF_SELECTOR, DEPLOYED_TOPIC, FACTORY_CODE_HASH, FACTORY_IMMUTABLES, FORWARDER_CODE_HASH, FORWARDER_IMMUTABLES, GAS_PRICE_ORACLE, L1_FEE_SELECTOR,
  LEGACY_FACTORY_CODE_HASH, LEGACY_FACTORY_IMMUTABLES, MAX_TX_GAS, SET_SWEEPER_SELECTOR, SWEEP_SELECTOR, SWEEPER_SELECTOR, SWEPT_TOPIC, TRANSFER_SELECTOR,
  balanceOfCall, buildSweepTransaction, codeMatches, factoryBuild, forwarderMatches, l1FeeCall, setSweeperCall, signedRaw, signingDigest, sweepCalldata,
  sweeperAnswer, transactionHash, transferCall, unsignedTransaction, word,
  type SweepTxFields,
} from '../../server/chain-gateway/transaction';
import { createGasSigner } from '../../server/chain-gateway/signer';
import { keccak256 } from '../../server/chain-gateway/keccak';
import { depositSalt, forwarderImplementation } from '../../server/chain-gateway/address';
import { MODULE_CODE_HASH, MODULE_IMMUTABLES } from '../../server/chain-gateway/safe';
import type { ChainNetwork } from '../../server/chain-gateway/config';

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');
const toBytes = (value: string) => Uint8Array.from(Buffer.from(value.replace(/^0x/, ''), 'hex'));
const integer = (bytes: Uint8Array) => BigInt('0x' + (hex(bytes) || '0'));
const randomBig = (bits: number) => integer(randomBytes(Math.ceil(bits / 8))) % (1n << BigInt(bits));
const HALF_N = secp256k1.Point.CURVE().n / 2n;
const ARTIFACTS = JSON.parse(readFileSync('contracts/crypto-gateway/artifacts.json', 'utf8')) as {
  contracts: Record<string, { abi: { type: string; name?: string; inputs?: { type: string }[] }[]; bytecode: string; deployedBytecode: string }>;
};
/** The factory of the build before 17.12.2026, with its sweep open to anyone. */
const LEGACY = JSON.parse(readFileSync('server-tests/chain-gateway/legacy-factory.json', 'utf8')) as {
  RoyalDepositFactory: { bytecode: string; deployedBytecode: string } };

const FACTORY = '0xfac7000000000000000000000000000000000001';
const USDC = '0x0000000000000000000000000000000000c0ffee';
const USDT = '0x0000000000000000000000000000000000000018';
const TREASURY = '0x7000000000000000000000000000000000000007';

function signerOf(key: Uint8Array) {
  return createGasSigner(key, '0x' + hex(privateToAddress(key)));
}

test('RLP encodes strings, integers and lists like the reference library', () => {
  const encoded = (item: RlpItem) => hex(rlpEncode(item));
  assert.equal(encoded(new Uint8Array()), '80');
  assert.equal(encoded(Uint8Array.of(0x0f)), '0f');
  assert.equal(encoded(Uint8Array.of(0x80)), '8180');
  assert.equal(encoded(1024n), '820400');
  assert.equal(encoded(0n), '80');
  assert.equal(encoded(127n), '7f');
  assert.equal(encoded(128n), '8180');
  assert.equal(encoded(new Uint8Array(55).fill(1)).slice(0, 2), 'b7');
  assert.equal(encoded(new Uint8Array(56).fill(1)).slice(0, 4), 'b838');
  assert.equal(encoded([]), 'c0');
  assert.equal(encoded([[], [[]], [[], [[]]]]), 'c7c0c1c0c3c0c1c0');
  assert.throws(() => rlpEncode(-1n), /negative/);
  const random = (depth: number): RlpItem => {
    const pick = Math.random();
    if (depth < 3 && pick < 0.3) return Array.from({ length: Math.floor(Math.random() * 6) }, () => random(depth + 1));
    if (pick < 0.55) return [0n, 1n, 127n, 128n, 255n, 256n, (1n << 64n) - 1n, randomBig(256)][Math.floor(Math.random() * 8)];
    const size = [0, 1, 1, 2, 55, 56, 57, 255, 256, 1100][Math.floor(Math.random() * 10)];
    const bytes = Uint8Array.from(randomBytes(size));
    if (size === 1 && Math.random() < 0.5) bytes[0] &= 0x7f;
    return bytes;
  };
  for (let i = 0; i < 500; i++) {
    const item = random(0);
    assert.equal(hex(rlpEncode(item)), hex(RLP.encode(item as never)), 'structure ' + i);
  }
  // A list longer than 55 bytes takes a length of its length.
  const long = [new Uint8Array(60), new Uint8Array(70_000)];
  assert.equal(hex(rlpEncode(long)), hex(RLP.encode(long)));
});

test('the EIP-155 example is reproduced byte for byte by the own encoder and the gas signer', () => {
  const key = toBytes('46'.repeat(32));
  // nonce 9, gas price 20 Gwei, gas 21000, to 0x35..35, value 1 ether, empty data, chain id 1.
  const base: RlpItem[] = [9n, 20_000_000_000n, 21_000n, toBytes('35'.repeat(20)), 10n ** 18n, new Uint8Array()];
  const digest = keccak256(rlpEncode([...base, 1n, 0n, 0n]));
  assert.equal(hex(digest), 'daf5a779ae972f972197303d7b574746c7ef83eadac0f2791ad23db92e4c8e53');
  const signature = signerOf(key).sign(digest);
  assert.equal(hex(rlpEncode([...base, BigInt(signature.yParity) + 35n + 2n, signature.r, signature.s])),
    'f86c098504a817c800825208943535353535353535353535353535353535353535880de0b6b3a76400008025a028ef61340bd939bc2195fe537567866003e1a15d3c71ff63e1590620aa636276a067cbe9d8997f761aecb703304b3800ccf555c9f3dc64214b297fb1966a3b6d83');
});

test('random type 2 and legacy transactions decode, recover to the payer and re-sign to the same bytes', () => {
  const chainIds = [1n, 84532n, (1n << 40n) - 1n];
  for (const type of [2, 0] as const) {
    let leadingZero = 0, key = secp256k1.utils.randomSecretKey(), signer = signerOf(key);
    for (let i = 0; (i < 300 || !leadingZero) && i < 20_000; i++) {
      if (i % 25 === 0) { key = secp256k1.utils.randomSecretKey(); signer = signerOf(key); }
      const maxFee = randomBig(128), tip = type === 2 ? maxFee - (maxFee > 0n ? randomBig(128) % maxFee : 0n) : maxFee;
      const size = Math.random() < 0.1 ? Math.floor(Math.random() * 4097) : Math.floor(Math.random() * 300);
      const fields: SweepTxFields = { type, chainId: chainIds[i % 3], nonce: randomBig(32), tip, maxFee, gasLimit: 21_001n + randomBig(24),
        to: '0x' + hex(randomBytes(20)), data: '0x' + hex(randomBytes(size)) };
      const digest = signingDigest(fields), signature = signer.sign(digest), raw = signedRaw(fields, signature), bytes = toBytes(raw);
      assert.equal(hex(digest), hex(keccak_256(unsignedTransaction(fields))));
      let decoded: Uint8Array[], v: bigint, independent: Uint8Array, recovered: Uint8Array;
      if (type === 2) {
        assert.equal(bytes[0], 2);
        decoded = RLP.decode(bytes.slice(1)) as Uint8Array[];
        assert.equal(decoded.length, 12);
        assert.deepEqual([integer(decoded[0]), integer(decoded[1]), integer(decoded[2]), integer(decoded[3]), integer(decoded[4])],
          [fields.chainId, fields.nonce, tip, maxFee, fields.gasLimit]);
        assert.deepEqual([hex(decoded[5]), hex(decoded[6]), '0x' + hex(decoded[7]), (decoded[8] as unknown as unknown[]).length],
          [fields.to.slice(2), '', fields.data, 0]);
        independent = keccak_256(Uint8Array.of(2, ...RLP.encode(decoded.slice(0, 9))));
        v = integer(decoded[9]);
        assert.ok(v === 0n || v === 1n);
        recovered = ecrecover(independent, v + 27n, setLengthLeft(decoded[10], 32), setLengthLeft(decoded[11], 32));
      } else {
        decoded = RLP.decode(bytes) as Uint8Array[];
        assert.equal(decoded.length, 9);
        assert.deepEqual([integer(decoded[0]), integer(decoded[1]), integer(decoded[2]), hex(decoded[3]), hex(decoded[4]), '0x' + hex(decoded[5])],
          [fields.nonce, maxFee, fields.gasLimit, fields.to.slice(2), '', fields.data]);
        v = integer(decoded[6]);
        assert.equal((v - 35n) / 2n, fields.chainId, 'EIP-155 v carries the chain id');
        independent = keccak_256(RLP.encode([...decoded.slice(0, 6), fields.chainId, new Uint8Array(), new Uint8Array()]));
        recovered = ecrecover(independent, v, setLengthLeft(decoded[7], 32), setLengthLeft(decoded[8], 32), fields.chainId);
      }
      const [r, s] = type === 2 ? [decoded[10], decoded[11]] : [decoded[7], decoded[8]];
      assert.equal(hex(independent), hex(digest));
      assert.equal('0x' + hex(publicToAddress(recovered)), signer.address);
      assert.ok(integer(s) <= HALF_N, 'low s');
      assert.ok(r[0] !== 0 && s[0] !== 0, 'integers carry no leading zero bytes');
      if (r.length < 32 || s.length < 32) leadingZero++;
      assert.equal(signedRaw(fields, signer.sign(signingDigest({ ...fields }))), raw, 'RFC 6979 signatures are deterministic');
      assert.equal(transactionHash(raw), '0x' + hex(keccak_256(bytes)));
    }
    assert.ok(leadingZero > 0, 'an r or s shorter than 32 bytes was met');
  }
});


test('calldata follows the ABI layout; selectors and topics match the table and the contract ABI', () => {
  const nobleHash = (text: string) => '0x' + hex(keccak_256(new TextEncoder().encode(text)));
  const plainWord = (value: string) => value.replace(/^0x/, '').toLowerCase().padStart(64, '0');
  const uint = (n: bigint) => n.toString(16).padStart(64, '0');
  // sweepData of contracts.test.ts.
  const sweepData = (salts: string[], token: string) =>
    nobleHash('sweep(bytes32[],address)').slice(0, 10) + uint(0x40n) + plainWord(token) + uint(BigInt(salts.length)) + salts.map(plainWord).join('');
  for (const count of [1, 2, 7, 100]) {
    const salts = Array.from({ length: count }, () => depositSalt(randomUUID()));
    assert.equal(sweepCalldata(salts, USDC), sweepData(salts, USDC));
  }
  const salt = depositSalt(randomUUID());
  assert.equal(sweepCalldata([salt.toUpperCase().replace('0X', '0x')], USDC.toUpperCase().replace('0X', '0x')), sweepData([salt], USDC), 'lower case');
  assert.throws(() => sweepCalldata([salt.slice(0, -2)], USDC), /Invalid salt/);
  assert.equal(transferCall(TREASURY, 0n), '0xa9059cbb' + plainWord(TREASURY) + uint(0n));
  assert.equal(l1FeeCall(300), '0xf1c7a58b' + uint(300n));
  assert.equal(word(5n), uint(5n));
  assert.throws(() => word(1n << 256n), /Invalid uint256/);
  assert.deepEqual([SWEEP_SELECTOR, TRANSFER_SELECTOR, L1_FEE_SELECTOR, SWEPT_TOPIC, DEPLOYED_TOPIC, GAS_PRICE_ORACLE], [
    '0x177a3f17', '0xa9059cbb', '0xf1c7a58b', '0xb54a956efa2885f605a691ebaa631db09ff8be97e46f62d97806ce1e88940e29',
    '0x273687ca5bbaf3be065b21baf881088db0dbc659b209a6568b0965d2badbd015', '0x420000000000000000000000000000000000000f',
  ]);
  const signature = (entry: { name?: string; inputs?: { type: string }[] }) => entry.name + '(' + (entry.inputs ?? []).map(input => input.type).join(',') + ')';
  const abi = ARTIFACTS.contracts.RoyalDepositFactory.abi;
  const sweep = abi.find(entry => entry.type === 'function' && entry.name === 'sweep')!;
  assert.equal(nobleHash(signature(sweep)).slice(0, 10), SWEEP_SELECTOR);
  for (const [name, topic] of [['Swept', SWEPT_TOPIC], ['DepositAddressDeployed', DEPLOYED_TOPIC]]) {
    assert.equal(nobleHash(signature(abi.find(entry => entry.type === 'event' && entry.name === name)!)), topic, name);
  }
  assert.equal(nobleHash('transfer(address,uint256)').slice(0, 10), TRANSFER_SELECTOR);
  assert.equal(BALANCE_OF_SELECTOR, '0x70a08231', 'the selector the forwarder calls');
  assert.equal(balanceOfCall(TREASURY), '0x70a08231' + '0'.repeat(24) + TREASURY.slice(2));
  assert.equal(nobleHash('getL1FeeUpperBound(uint256)').slice(0, 10), L1_FEE_SELECTOR);
  // The sweeper the gateway reads before sweeping and the call the casino wallet sends to change it.
  for (const [name, selector] of [['sweeper', SWEEPER_SELECTOR], ['setSweeper', SET_SWEEPER_SELECTOR]] as const) {
    assert.equal(nobleHash(signature(abi.find(entry => entry.type === 'function' && entry.name === name)!)).slice(0, 10), selector, name);
  }
  assert.deepEqual([SWEEPER_SELECTOR, SET_SWEEPER_SELECTOR], ['0x9189a59e', '0x23d4c2ba']);
  assert.equal(setSweeperCall(TREASURY.toUpperCase().replace('0X', '0x')), '0x23d4c2ba' + plainWord(TREASURY));
  assert.equal(sweeperAnswer('0x' + plainWord(TREASURY).toUpperCase()), TREASURY);
  for (const answer of ['0x', '0x' + uint(1n << 160n), '0x' + plainWord(TREASURY) + '00', '0x' + plainWord(TREASURY).slice(2), 'oops']) {
    assert.equal(sweeperAnswer(answer), null, answer);
  }
});

test('the immutable offsets are the ones solc reports for the artifacts', () => {
  const sources = Object.fromEntries(['RoyalDepositFactory.sol', 'RoyalDepositForwarder.sol', 'RoyalSafePayoutModule.sol']
    .map(file => [file, { content: readFileSync('contracts/crypto-gateway/' + file, 'utf8') }]));
  const settings = { optimizer: { enabled: true, runs: 200 }, evmVersion: 'cancun',
    outputSelection: { '*': { '*': ['evm.deployedBytecode.object', 'evm.deployedBytecode.immutableReferences'], '': ['ast'] } } };
  const output = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources, settings })));
  // AST ids of the immutables by name, so the offsets are matched to the right variable.
  const names = new Map<number, string>();
  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    const n = node as Record<string, unknown>;
    if (n.nodeType === 'VariableDeclaration' && n.mutability === 'immutable') names.set(Number(n.id), String(n.name));
    for (const value of Object.values(n)) (Array.isArray(value) ? value : [value]).forEach(walk);
  };
  for (const source of Object.values(output.sources)) walk((source as { ast: unknown }).ast);
  const offsets = (file: string, name: string) => {
    const compiled = output.contracts[file][name].evm.deployedBytecode;
    assert.equal('0x' + compiled.object, ARTIFACTS.contracts[name].deployedBytecode, name + ' compiles to the artifact');
    return Object.fromEntries(Object.entries(compiled.immutableReferences as Record<string, { start: number; length: number }[]>)
      .map(([id, refs]) => { assert.ok(refs.every(r => r.length === 32)); return [names.get(Number(id))!, refs.map(r => r.start)]; }));
  };
  assert.deepEqual(offsets('RoyalDepositFactory.sol', 'RoyalDepositFactory'), FACTORY_IMMUTABLES);
  assert.deepEqual(offsets('RoyalDepositForwarder.sol', 'RoyalDepositForwarder'), FORWARDER_IMMUTABLES);
  assert.deepEqual(offsets('RoyalSafePayoutModule.sol', 'RoyalSafePayoutModule'), MODULE_IMMUTABLES);
  // The Safe payout module's code hash is that of its artifact, whose immutables are zero.
  assert.equal('0x' + hex(keccak_256(toBytes(ARTIFACTS.contracts.RoyalSafePayoutModule.deployedBytecode))), MODULE_CODE_HASH);
});

test('the code checks match the artifacts and a real deployment, and only with the configured treasury, logic and factory in place', async () => {
  const { RoyalDepositFactory: factoryArtifact, RoyalDepositForwarder: forwarderArtifact } = ARTIFACTS.contracts;
  assert.equal('0x' + hex(keccak_256(toBytes(factoryArtifact.deployedBytecode))), FACTORY_CODE_HASH);
  assert.equal('0x' + hex(keccak_256(toBytes(forwarderArtifact.deployedBytecode))), FORWARDER_CODE_HASH);
  const evm = await createEVM();
  const deployer = '0x1000000000000000000000000000000000000001';
  await evm.stateManager.putAccount(createAddressFromString(deployer), createAccount({ balance: 10n ** 21n }));
  const sweeper = '0x5eeb000000000000000000000000000000000005';
  const deployed = await evm.runCall({ caller: createAddressFromString(deployer), data: toBytes(factoryArtifact.bytecode + word(TREASURY) + word(sweeper)),
    gasLimit: 10_000_000n });
  assert.ok(!deployed.execResult.exceptionError && deployed.createdAddress);
  const factory = deployed.createdAddress!.toString().toLowerCase(), logic = forwarderImplementation(factory);
  const code = async (address: string) => '0x' + hex(await evm.stateManager.getCode(createAddressFromString(address)));
  const factoryCode = await code(factory), logicCode = await code(logic);
  assert.ok(logicCode.length > 2, 'the logic lives at the address the server derives');
  const factoryOk = (code: string, logicAddress: string, treasury: string) => codeMatches(code, FACTORY_CODE_HASH,
    [{ word: word(logicAddress), offsets: FACTORY_IMMUTABLES.implementation }, { word: word(treasury), offsets: FACTORY_IMMUTABLES.treasury }]);
  const forwarderOk = (code: string, treasury: string) => forwarderMatches(code, factory, treasury);
  assert.ok(factoryOk(factoryCode, logic, TREASURY));
  assert.ok(forwarderOk(logicCode, TREASURY));
  assert.equal(factoryBuild(factoryCode, factory, TREASURY), 'current');
  assert.ok(!forwarderMatches(logicCode, FACTORY, TREASURY), 'a logic obeying another factory');
  assert.ok(!codeMatches(factoryCode, FACTORY_CODE_HASH, [{ word: word(logic), offsets: FACTORY_IMMUTABLES.implementation }]), 'every immutable is needed');
  // Another treasury in the settings than in the factory, or a factory of another treasury, never matches.
  const other = '0x7000000000000000000000000000000000000008';
  assert.ok(!factoryOk(factoryCode, logic, other));
  assert.ok(!forwarderOk(logicCode, other));
  assert.ok(!factoryOk(factoryCode, forwarderImplementation(FACTORY), TREASURY), 'another logic address');
  assert.ok(!factoryOk('0x', logic, TREASURY), 'no code: the factory is not deployed');
  // Code whose immutables are zero carries no treasury and no logic: whatever the settings, it is refused.
  assert.ok(!factoryOk(factoryArtifact.deployedBytecode, logic, TREASURY), 'a factory with zero immutables');
  assert.ok(!forwarderOk(forwarderArtifact.deployedBytecode, TREASURY), 'a forwarder with zero immutables');
  // One immutable right and another one zero is refused as well.
  const patch = (code: string, offset: number, value: string) => code.slice(0, 2 + 2 * offset) + value + code.slice(2 + 2 * (offset + 32));
  assert.ok(!factoryOk(patch(factoryCode, FACTORY_IMMUTABLES.implementation[1], '0'.repeat(64)), logic, TREASURY), 'the second logic reference is zero');
  assert.ok(!forwarderOk(patch(logicCode, FORWARDER_IMMUTABLES.treasury[2], word(other)), TREASURY), 'one treasury reference is another address');
  assert.ok(!forwarderOk(patch(logicCode, FORWARDER_IMMUTABLES.factory[1], word(other)), TREASURY), 'one factory reference is another address');
  assert.throws(() => codeMatches(factoryCode, FACTORY_CODE_HASH, [{ word: '0x1234', offsets: [0] }]), /Invalid code word/);
  assert.deepEqual([factoryBuild('0x', factory, TREASURY), factoryBuild(factoryCode, factory, other), factoryBuild(factoryCode, FACTORY, TREASURY)],
    [null, null, null]);

  // The build before 17.12.2026 at the same deployer and nonce: recognised as legacy (to be replaced), never as ours.
  const old = await createEVM();
  await old.stateManager.putAccount(createAddressFromString(deployer), createAccount({ balance: 10n ** 21n }));
  const legacy = await old.runCall({ caller: createAddressFromString(deployer), data: toBytes(LEGACY.RoyalDepositFactory.bytecode + word(TREASURY)),
    gasLimit: 10_000_000n });
  assert.equal(legacy.createdAddress!.toString().toLowerCase(), factory);
  const legacyCode = '0x' + hex(await old.stateManager.getCode(createAddressFromString(factory)));
  assert.equal('0x' + hex(keccak_256(toBytes(LEGACY.RoyalDepositFactory.deployedBytecode))), LEGACY_FACTORY_CODE_HASH);
  assert.ok(codeMatches(legacyCode, LEGACY_FACTORY_CODE_HASH, [{ word: word(logic), offsets: LEGACY_FACTORY_IMMUTABLES.implementation },
    { word: word(TREASURY), offsets: LEGACY_FACTORY_IMMUTABLES.treasury }]));
  assert.deepEqual([factoryBuild(legacyCode, factory, TREASURY), factoryBuild(legacyCode, factory, other), factoryOk(legacyCode, logic, TREASURY)],
    ['legacy', null, false]);
  assert.ok(!forwarderOk('0x' + hex(await old.stateManager.getCode(createAddressFromString(logic))), TREASURY), 'its forwarder obeys anyone');
});

test('a sweep transaction is checked before signing', () => {
  const settings = { enabled: true, treasury: TREASURY, txType: 'eip1559' as const, l1Fee: 'op-stack' as const, maxFeeWei: 50_000_000n, minTipWei: 1_000_000n,
    nativeUsdCents: 500_000n, maxFeeShareBps: 100, batchUnits: 500_000_000n, maxWaitMs: 3_600_000, maxAddresses: 3, lowGasWei: 10n ** 16n, symbol: 'ETH' as const };
  const network: ChainNetwork = { id: 'base-sepolia', name: 'Base Sepolia', chainId: 84532, factory: FACTORY, blockSeconds: 2, maxBlockRange: 500, lookbackSeconds: 3600,
    tokens: [{ symbol: 'USDC', contract: USDC, decimals: 6, currency: 'USD' }, { symbol: 'USDT', contract: USDT, decimals: 18, currency: 'USD' }],
    primaryRpc: 'https://a.example', secondaryRpc: 'https://b.example', dailyRequestBudget: { primary: 100000, secondary: 100000 }, depositRisk: { mode: 'testnet-skip' as const, holdScore: 71 }, sweep: settings };
  const salts = [depositSalt(randomUUID()), depositSalt(randomUUID())], fees = { tip: 1_000_000n, maxFee: 50_000_000n };
  const fields = buildSweepTransaction(network, USDT, salts, 7n, fees, 300_000n);
  assert.deepEqual(fields, { type: 2, chainId: 84532n, nonce: 7n, tip: 1_000_000n, maxFee: 50_000_000n, gasLimit: 300_000n, to: FACTORY, data: sweepCalldata(salts, USDT) });
  const legacy = { ...network, sweep: { ...settings, txType: 'legacy' as const } };
  assert.equal(buildSweepTransaction(legacy, USDC, salts, 0n, { tip: 3n, maxFee: 3n }, 21_001n).type, 0);
  const rejects = (run: () => unknown, pattern: RegExp, label: string) => assert.throws(run, pattern, label);
  rejects(() => buildSweepTransaction(network, TREASURY, salts, 7n, fees, 300_000n), /Token is not configured/, 'a token outside the list');
  rejects(() => buildSweepTransaction(network, USDC, [], 7n, fees, 300_000n), /Invalid sweep salts/, 'no salts');
  rejects(() => buildSweepTransaction(network, USDC, [...salts, ...[1, 2].map(() => depositSalt(randomUUID()))], 7n, fees, 300_000n), /Invalid sweep salts/, 'over maxAddresses');
  rejects(() => buildSweepTransaction(network, USDC, [salts[0], salts[0].toUpperCase().replace('0X', '0x')], 7n, fees, 300_000n), /Invalid sweep salts/, 'a repeated salt');
  rejects(() => buildSweepTransaction(network, USDC, [salts[0].slice(0, 64)], 7n, fees, 300_000n), /Invalid sweep salts/, 'a short salt');
  rejects(() => buildSweepTransaction(network, USDC, salts, 7n, { tip: 1n, maxFee: 50_000_001n }, 300_000n), /Invalid sweep fees/, 'above the ceiling');
  rejects(() => buildSweepTransaction(network, USDC, salts, 7n, { tip: 2n, maxFee: 1n }, 300_000n), /Invalid sweep fees/, 'tip above max fee');
  rejects(() => buildSweepTransaction(network, USDC, salts, 7n, { tip: -1n, maxFee: 1n }, 300_000n), /Invalid sweep fees/, 'negative tip');
  rejects(() => buildSweepTransaction(legacy, USDC, salts, 7n, { tip: 1n, maxFee: 2n }, 300_000n), /Invalid sweep fees/, 'legacy has one gas price');
  rejects(() => buildSweepTransaction(network, USDC, salts, 7n, fees, 21_000n), /Invalid sweep gas limit/, 'gas limit 21000');
  rejects(() => buildSweepTransaction(network, USDC, salts, 7n, fees, MAX_TX_GAS + 1n), /Invalid sweep gas limit/, 'gas limit over the cap');
  rejects(() => buildSweepTransaction(network, USDC, salts, -1n, fees, 300_000n), /Invalid sweep nonce/, 'negative nonce');
  rejects(() => buildSweepTransaction({ ...network, sweep: undefined }, USDC, salts, 7n, fees, 300_000n), /no sweep settings/, 'no sweep block');
  rejects(() => buildSweepTransaction({ ...network, factory: FACTORY.toUpperCase().replace('0X', '0x') }, USDC, salts, 7n, fees, 300_000n), /Invalid sweep recipient/,
    'the recipient must be the configured factory');
  assert.throws(() => signedRaw({ ...fields, data: '0x123' }, { yParity: 0, r: 1n, s: 1n }), /Invalid hex data/);
  assert.throws(() => signedRaw(fields, { yParity: 2 as 0, r: 1n, s: 1n }), /Invalid signature/);
});
