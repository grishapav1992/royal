// Writes the compiled part of server/chain-gateway/tron-code.ts from the TRON contracts. Run after every change of them, after
// compile-contracts.mjs --write: node scripts/crypto-gateway/write-tron-code.mjs. server-tests/chain-gateway/tron.test.ts compares the result.
import { createRequire } from 'node:module';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { COMPILER_SETTINGS } from './compile-contracts.mjs';

const solc = createRequire(import.meta.url)('solc');
const folder = new URL('../../contracts/crypto-gateway/', import.meta.url), target = new URL('../../server/chain-gateway/tron-code.ts', import.meta.url);
const sources = Object.fromEntries(readdirSync(folder).filter(name => name.endsWith('.sol')).map(name => [name, { content: readFileSync(new URL(name, folder), 'utf8') }]));
const settings = { ...COMPILER_SETTINGS, outputSelection: { '*': { '*': ['evm.bytecode.object', 'evm.deployedBytecode'], '': ['ast'] } } };
const output = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources, settings })));
const errors = (output.errors ?? []).filter(e => e.severity === 'error');
if (errors.length) throw new Error(errors.map(e => e.formattedMessage).join('\n'));

// solc names an immutable by the number of its declaration.
const names = {};
const walk = node => {
  if (!node || typeof node !== 'object') return;
  if (node.nodeType === 'VariableDeclaration') names[node.id] = node.name;
  Object.values(node).forEach(walk);
};
Object.values(output.sources).forEach(source => walk(source.ast));

const compiled = name => {
  const { bytecode, deployedBytecode } = output.contracts[name + '.sol'][name].evm;
  const places = Object.entries(deployedBytecode.immutableReferences).map(([id, found]) => `${names[id]}: [${found.map(f => f.start).sort((a, b) => a - b).join(', ')}]`).sort();
  return { hash: '0x' + Buffer.from(keccak_256(Buffer.from(deployedBytecode.object, 'hex'))).toString('hex'), places: `{ ${places.join(', ')} } as const`, creation: bytecode.object };
};
const [factory, forwarder, vault] = ['RoyalTronDepositFactory', 'RoyalTronDepositForwarder', 'RoyalTronVault'].map(compiled);
const creation = forwarder.creation.match(/.{1,150}/g).map((line, i) => `${i ? '  + ' : ''}'${i ? '' : '0x'}${line}'`).join('\n');
const text = readFileSync(target, 'utf8'), start = text.indexOf('// <compiled>'), end = text.indexOf('// </compiled>');
if (start < 0 || end < start) throw new Error('tron-code.ts has no compiled part');
writeFileSync(target, `${text.slice(0, start)}// <compiled>
export const TRON_FACTORY_CODE_HASH = '${factory.hash}';
export const TRON_FACTORY_IMMUTABLES = ${factory.places};
export const TRON_FORWARDER_CODE_HASH = '${forwarder.hash}';
export const TRON_FORWARDER_IMMUTABLES = ${forwarder.places};
export const TRON_VAULT_CODE_HASH = '${vault.hash}';
export const TRON_VAULT_IMMUTABLES = ${vault.places};
export const TRON_FORWARDER_CREATION = ${creation};
${text.slice(end)}`);
console.log('tron-code.ts written');
