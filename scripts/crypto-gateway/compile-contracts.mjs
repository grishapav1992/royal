// Compile the crypto gateway contracts with the pinned solc-js compiler.
// Usage: node scripts/crypto-gateway/compile-contracts.mjs [--write] [--with-tests]
// Without --write it only prints a summary; --write updates contracts/crypto-gateway/artifacts.json.
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import solc from 'solc';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const contractsDir = join(root, 'contracts', 'crypto-gateway');
export const COMPILER_SETTINGS = {
  optimizer: { enabled: true, runs: 200 },
  evmVersion: 'cancun',
  outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object', 'evm.deployedBytecode.object'] } },
};

function collect(dir, includeTests) {
  const sources = {};
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'test' && !includeTests) continue;
      Object.assign(sources, collect(full, includeTests));
    } else if (entry.name.endsWith('.sol')) {
      sources[relative(contractsDir, full)] = { content: readFileSync(full, 'utf8') };
    }
  }
  return sources;
}

export function compileGatewayContracts({ includeTests = false } = {}) {
  const input = { language: 'Solidity', sources: collect(contractsDir, includeTests), settings: COMPILER_SETTINGS };
  const output = JSON.parse(solc.compile(JSON.stringify(input)));
  const errors = (output.errors ?? []).filter((e) => e.severity === 'error');
  if (errors.length) throw new Error(errors.map((e) => e.formattedMessage).join('\n'));
  const warnings = (output.errors ?? []).filter((e) => e.severity !== 'error').map((e) => e.formattedMessage);
  const contracts = {};
  for (const [file, byName] of Object.entries(output.contracts)) {
    for (const [name, c] of Object.entries(byName)) {
      contracts[name] = {
        source: file,
        abi: c.abi,
        bytecode: '0x' + c.evm.bytecode.object,
        deployedBytecode: '0x' + c.evm.deployedBytecode.object,
      };
    }
  }
  return { compiler: solc.version(), settings: COMPILER_SETTINGS, contracts, warnings };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const result = compileGatewayContracts({ includeTests: process.argv.includes('--with-tests') });
  for (const w of result.warnings) console.warn(w);
  for (const [name, c] of Object.entries(result.contracts)) {
    console.log(`${name}: ${(c.bytecode.length - 2) / 2} bytes creation, ${(c.deployedBytecode.length - 2) / 2} bytes runtime`);
  }
  if (process.argv.includes('--write')) {
    // Deployable contracts only: interfaces compile to empty bytecode and are left out.
    const production = Object.fromEntries(
      Object.entries(result.contracts).filter(([, c]) => !c.source.startsWith('test/') && c.bytecode !== '0x'),
    );
    const artifact = { compiler: result.compiler, settings: result.settings, contracts: production };
    writeFileSync(join(contractsDir, 'artifacts.json'), JSON.stringify(artifact, null, 2) + '\n');
    console.log('artifacts.json written');
  }
}
