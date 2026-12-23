// Collect the switch of the own cashier on test coins into one folder for the server. No key goes into it.
// Usage: node deployment/releases/cashier-test-20261223-v1/prepare.mjs <Telegram chat of the owner> <empty-destination>
// The network file with the chat is written as networks.server.json (0600): it belongs to the closed folder of the payment secrets.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const FOLDER = 'deployment/releases/cashier-test-20261223-v1';
/** The backup program on the server, read on 23.12.2026. */
const OPERATIONS_BEFORE = '73d92284b89d60b671493071f9f6e3d69edf4303bb1f423bc87fd5fb3b857bd6';
const [chat, destination] = process.argv.slice(2);
if (!/^[1-9]\d{4,14}$/.test(chat ?? '') || !destination) throw Error('Specify the private chat and an empty destination');
const git = (...args) => execFileSync('git', args, { maxBuffer: 64 * 1024 ** 2 });
if (git('status', '--porcelain').length) throw Error('Prepare from a clean committed checkout');
const sourceCommit = git('rev-parse', 'HEAD').toString().trim(), out = resolve(destination), files = {};
git('fetch', '-q', 'origin', 'main');
git('merge-base', '--is-ancestor', sourceCommit, 'origin/main');
mkdirSync(out);
for (const [name, path] of Object.entries({ 'configure.py': FOLDER + '/configure.py', 'compose.cashier-test.yaml': FOLDER + '/compose.cashier-test.yaml',
  'operations.py': 'deployment/finance/operations.py' })) {
  const bytes = git('show', sourceCommit + ':' + path);
  writeFileSync(resolve(out, name), bytes, { flag: 'wx' });
  files[name] = createHash('sha256').update(bytes).digest('hex');
}
const networks = { ...JSON.parse(git('show', sourceCommit + ':' + FOLDER + '/networks.json')), telegram: { chatId: chat } };
writeFileSync(resolve(out, 'networks.server.json'), JSON.stringify(networks, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
writeFileSync(resolve(out, 'install-manifest.json'), JSON.stringify({ sourceCommit, operationsBefore: OPERATIONS_BEFORE, files }, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify({ sourceCommit, files: Object.keys(files) }));
