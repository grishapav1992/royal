import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const script = resolve('deployment/mirror-proxy/render-config.sh');

/** Renders the mirror configuration with a stand-in for docker. The address is an example, never the real one. */
function render(address) {
  const root = mkdtempSync(join(tmpdir(), 'mirror-admin-'));
  try {
    mkdirSync(join(root, 'bin'));
    writeFileSync(join(root, 'bin/docker'), '#!/bin/sh\nexit 0\n');
    chmodSync(join(root, 'bin/docker'), 0o755);
    writeFileSync(join(root, 'domains.txt'), 'one.example\ntwo.example\n');
    if (address !== undefined) writeFileSync(join(root, 'admin-path.local'), address);
    const result = spawnSync('bash', [script], { encoding: 'utf8',
      env: { ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}`, ROYAL_MIRROR_ROOT: root, ROYAL_API_HOST: 'backend.example' } });
    const config = join(root, 'Caddyfile');
    return { status: result.status, output: result.stdout + result.stderr, config: existsSync(config) ? readFileSync(config, 'utf8') : '' };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
const count = (text, part) => text.split(part).length - 1;
const CLOSED = ['/admin', '/admin/*', '/admin.html'].map(path => `\thandle ${path} {\n\t\theader Cache-Control "no-store"\n\t\trespond 404\n\t}\n`);

test('the mirror opens the cabinet only at the address kept on the server and never prints it', () => {
  const { status, output, config } = render('/example-cabinet\n');
  assert.equal(status, 0, output);
  // Two domains and the plain HTTP site.
  assert.equal(count(config, '\thandle /example-cabinet {\n\t\trewrite * /admin.html\n'), 3);
  for (const block of CLOSED) assert.equal(count(config, block), 3, block);
  assert.ok(!output.includes('example-cabinet'), output);
});

test('without the address the cabinet stays closed', () => {
  const { status, config } = render();
  assert.equal(status, 0);
  assert.ok(!config.includes('rewrite * /admin.html'));
  for (const block of CLOSED) assert.equal(count(config, block), 3, block);
});

test('a malformed or occupied address stops before the configuration is written and is not printed', () => {
  for (const address of ['', 'no-slash', '/ab', '/two/parts', '/Upper-Case', '/x{respond}', '/star-*', '/admin', '/assets', '/healthz', '/matchmake']) {
    const { status, output, config } = render(address);
    assert.equal(status, 1, address);
    assert.equal(config, '', address);
    if (address.length > 3 && address !== '/admin') assert.ok(!output.includes(address), address);
  }
});

test('the backend does not serve the page and keeps the cabinet API', () => {
  const caddyfile = readFileSync('deployment/Caddyfile', 'utf8');
  assert.match(caddyfile, /@closedAdmin path \/admin \/admin\/\* \/admin\.html\n\s*handle @closedAdmin \{\n\s*header Cache-Control "no-store"\n\s*respond 404\n\s*\}/);
  assert.ok(caddyfile.indexOf('handle @closedAdmin') < caddyfile.indexOf('reverse_proxy game:2567'));
  assert.ok(!caddyfile.includes('/api/admin/*'));
});

test('a publication checks the closed addresses and does not print the open one', () => {
  const publish = readFileSync('deployment/mirror-proxy/publish-mirror.sh', 'utf8');
  assert.match(publish, /^check \/admin\.html 404$/m);
  assert.match(publish, /^check \/admin 404$/m);
  for (const line of publish.split('\n').filter(line => line.includes('printf') && !line.includes('curl'))) assert.ok(!line.includes('admin-path.local'), line);
});
