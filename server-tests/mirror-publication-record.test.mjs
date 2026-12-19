import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const workflow = readFileSync(resolve('.github/workflows/mirror-publish.yml'), 'utf8');
const job = workflow.slice(workflow.indexOf('\n  record:\n'));
const step = job.slice(job.indexOf('- name: Append and push the deployment record'));
const script = step.slice(step.indexOf('        run: |\n') + '        run: |\n'.length).replace(/^ {10}/gm, '');
const journal = 'deployment/SERVER.md';
const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
const identity = { GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@example.test', GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 'test@example.test',
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };

/** A remote whose main gained records after the release branch was cut, and a job checkout. */
function stand(t) {
  const root = mkdtempSync(join(tmpdir(), 'mirror-record-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env, ...identity };
  const git = (dir, ...args) => execFileSync(real, args, { cwd: dir, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const remote = join(root, 'remote.git'), other = join(root, 'other'), job = join(root, 'job'), bin = join(root, 'bin');
  git(root, 'init', '-q', '--bare', '-b', 'main', remote);
  git(root, 'clone', '-q', remote, other);
  git(other, 'checkout', '-q', '-B', 'main');
  const write = text => { mkdirSync(join(other, 'deployment'), { recursive: true }); writeFileSync(join(other, journal), text); git(other, 'add', '.'); git(other, 'commit', '-q', '-m', 'record'); };
  write('# Журнал\n');
  git(other, 'push', '-q', 'origin', 'main', 'main:release');
  write('# Журнал\n\n## Позже в main\n');
  git(other, 'push', '-q', 'origin', 'main');
  mkdirSync(bin);
  writeFileSync(join(bin, 'sleep'), '#!/bin/sh\nexit 0\n');
  chmodSync(join(bin, 'sleep'), 0o755);
  const run = (branch, reason = 'Причина') => {
    git(root, 'clone', '-q', '-b', branch, remote, job);
    return spawnSync('bash', ['-e', '-c', script], { cwd: job, encoding: 'utf8', env: { ...env, PATH: bin + ':' + process.env.PATH,
      SOURCE_COMMIT: 'a'.repeat(40), BASE_COMMIT: 'b'.repeat(40), REASON: reason, MIRROR_HOST: 'mirror.test', ROYAL_API_HOST: 'api.test' } });
  };
  return { root, bin, other, git, run, saved: () => git(remote, 'show', 'main:' + journal), count: () => Number(git(remote, 'rev-list', '--count', 'main')) };
}

test('the record job starts from main and keeps workflow expressions out of the shell', () => {
  assert.match(job, /uses: actions\/checkout@v7\n\s+with:\n\s+ref: main\n/);
  assert.doesNotMatch(script, /\$\{\{/);
});

test('a release from an older branch is recorded after the newer records of main', t => {
  const s = stand(t), result = s.run('release', 'Окно `touch owned` $(touch owned) "награды"');
  assert.equal(result.status, 0, result.stderr);
  const text = s.saved();
  assert.ok(text.startsWith('# Журнал\n\n## Позже в main\n\n## Публикация зеркала ' + 'a'.repeat(40) + '\n\n- Коммит: '));
  assert.ok(text.includes('- Основа: ' + 'b'.repeat(40) + '\n'));
  assert.ok(text.includes('- Причина: Окно `touch owned` $(touch owned) "награды"\n'));
  assert.ok(text.includes('- Хост зеркала: mirror.test, бэкенд: api.test\n'));
  assert.equal(s.count(), 3);
});

test('a record pushed at the same moment is kept and ours follows it once', t => {
  const s = stand(t);
  writeFileSync(join(s.other, journal), '# Журнал\n\n## Позже в main\n\n## Чужая запись\n');
  s.git(s.other, 'commit', '-q', '-am', 'competing record');
  // The first push of the job is overtaken by another chat.
  writeFileSync(join(s.bin, 'git'), `#!/bin/sh
if [ "$1" = push ] && [ ! -e "${s.root}/raced" ]; then
  : > "${s.root}/raced"
  "${real}" -C "${s.other}" push -q origin main
fi
exec "${real}" "$@"
`);
  chmodSync(join(s.bin, 'git'), 0o755);
  const result = s.run('main');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /попытка 1/);
  const text = s.saved();
  assert.ok(text.indexOf('## Чужая запись') < text.indexOf('## Публикация зеркала'));
  assert.equal(text.split('## Публикация зеркала').length, 2);
  assert.equal(s.count(), 4);
});

test('a record that can never be pushed fails loudly and says that the site is already updated', t => {
  const s = stand(t);
  writeFileSync(join(s.bin, 'git'), `#!/bin/sh\n[ "$1" = push ] && exit 1\nexec "${real}" "$@"\n`);
  chmodSync(join(s.bin, 'git'), 0o755);
  const result = s.run('main');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /сайт уже обновлён/);
  assert.equal(s.count(), 2);
});
