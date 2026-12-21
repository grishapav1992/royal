"""Activate the auth API only after the mirror serves the links. Read the one key from stdin."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

sys.dont_write_bytecode = True
from deploy import NAME, ROOT, SUPPORT, require, sha, validate

KEY = 'ROYAL_AUTH_MAIL_API_KEY'
SITE = 'ROYAL_AUTH_MAIL_SITE_URL'
LIVE = Path('/opt/royal')
FILES = ['compose.yaml', '.env']
ANCHOR = '      PUBLIC_ORIGIN: ${PUBLIC_ORIGIN:?Set PUBLIC_ORIGIN to the HTTPS address}\n'
LINES = ''.join('      ' + k + ': ${' + k + ':-}\n' for k in (KEY, SITE))


def read(name):
    return json.loads((ROOT / name).read_bytes())


def docker(*args):
    return json.loads(subprocess.run(['docker', *args], cwd=LIVE, capture_output=True, check=True).stdout)


def env(config):
    return dict(item.split('=', 1) for item in config['Env'])


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def check_config(base, compose, dotenv, key):
    args = ['compose', '--project-directory', str(LIVE), '--env-file', str(dotenv)]
    for name in base.COMPOSE:
        args += ['-f', str(compose if name == FILES[0] else LIVE / name)]
    config = docker(*args, 'config', '--format', 'json')
    game = config['services']['game']
    image = docker('image', 'inspect', game.get('image') or 'royal-game')[0]
    require(image['Id'] == read('published.json')['runningImage'], 'Game image tag moved')
    values = game['environment']
    if key:
        require(values.pop(KEY, None) == key and values.pop(SITE, None) == 'https://royal-park.top', 'Wrong mail settings')
    require(KEY not in values and SITE not in values, 'Unexpected mail settings')
    return config, {**env(image['Config']), **{k: str(v) for k, v in values.items() if v is not None}}


def replace(files):
    for name in FILES:
        target = LIVE / name
        stat = target.stat()
        path = files / name
        os.chown(path, stat.st_uid, stat.st_gid)
        os.chmod(path, 0o600 if name == '.env' else stat.st_mode & 0o777)
        os.replace(path, target)


def configure(base, enable, key):
    published = read('after.json')
    before = base.snapshot()
    built = read('build-result.json')
    base.publication_backup(built)
    base.publication_capacity()
    for field in ('sourceCommit', 'program', 'preparedProgram', 'preparedImage', 'source', 'moduleFiles', 'moduleHostContract', 'protectedPrograms'):
        require(before[field] == published[field], 'Release changed: ' + field)
    require(before['container']['image'] == built['image'] and before['container']['health'] == 'healthy', 'Game changed')
    if enable:
        base.settings(before)
    else:
        require(before['configHashes'] == read('mail-enabled.json')['configHashes'], 'Later configuration prevents rollback')
    require(all((LIVE / name).is_file() and not (LIVE / name).is_symlink() for name in FILES), 'Unsafe config path')
    running = env(docker('inspect', 'royal-game-1')[0]['Config'])
    old_key = running.get(KEY)
    require((enable and not old_key) or (not enable and old_key), 'Unexpected activation state')
    saved = base.BACKUP / 'mail-settings'
    with tempfile.TemporaryDirectory(dir=LIVE, prefix='.auth-settings-') as name:
        tmp = Path(name)
        restore = tmp / 'restore'
        restore.mkdir(mode=0o700)
        for file in FILES:
            shutil.copyfile(LIVE / file, restore / file)
        if enable:
            compose = (LIVE / 'compose.yaml').read_text()
            dotenv = (LIVE / '.env').read_bytes()
            require(compose.count(ANCHOR) == 1 and all(k not in compose and k.encode() not in dotenv for k in (KEY, SITE)), 'Unexpected baseline')
            (tmp / 'compose.yaml').write_text(compose.replace(ANCHOR, LINES + ANCHOR))
            (tmp / '.env').write_bytes(dotenv + ('\n' + KEY + '=' + key + '\n' + SITE + '=https://royal-park.top\n').encode())
        else:
            for file in FILES:
                require(digest(saved / file) == published['configHashes'][file], 'Original config changed')
                shutil.copyfile(saved / file, tmp / file)
        current, previous = check_config(base, LIVE / FILES[0], LIVE / FILES[1], old_key)
        planned, expected = check_config(base, tmp / FILES[0], tmp / FILES[1], key)
        mail = lambda value: {KEY: value, SITE: 'https://royal-park.top'} if value else {}
        require(current == planned and previous == expected and running == {**previous, **mail(old_key)}, 'Other settings would change')
        if enable and not saved.exists():
            shutil.copytree(restore, saved)
        require(all(digest(saved / f) == published['configHashes'][f] for f in FILES), 'Backup differs')
        gate = base.quiet_gate()
        changed = False
        inflight = False
        try:
            try:
                gate.confirm()
                require(all(digest(LIVE / f) == before['configHashes'][f] for f in FILES), 'Config changed before swap')
                changed = True
                replace(tmp)
                inflight = True
                base.compose(gate)
                inflight = False
                gate.release()
            finally:
                gate.close()
            base.healthy()
            actual = env(docker('inspect', 'royal-game-1')[0]['Config'])
            require(actual == {**expected, **mail(key)}, 'Unexpected environment after restart')
            after = base.snapshot()
            for field in ('program', 'source', 'moduleFiles', 'moduleHostContract', 'protectedPrograms', 'preparedImage'):
                require(after[field] == before[field], 'Unexpected change: ' + field)
            for field in ('mounts', 'image', 'host', 'composeFiles'):
                require(after['container'][field] == before['container'][field], 'Container changed: ' + field)
            for service, profile in before['serviceProfiles'].items():
                if service != 'royal-game-1':
                    require(profile == after['serviceProfiles'][service], 'Another service changed')
            if not enable:
                base.settings(after)
            base.write('mail-enabled.json' if enable else 'mail-disabled.json', {'configHashes': after['configHashes']})
            print(json.dumps({'authMailEnabled': enable, 'health': after['container']['health'], 'sourceCommit': after['sourceCommit']}))
        except BaseException as error:
            if inflight or getattr(error, 'daemon_outcome_unknown', False):
                print('Inspect the daemon before further changes', file=sys.stderr)
            elif changed:
                rollback = base.quiet_gate()
                try:
                    rollback.confirm()
                    replace(restore)
                    base.compose(rollback)
                    rollback.release()
                finally:
                    rollback.close()
                base.healthy()
            raise


if __name__ == '__main__':
    os.umask(0o077)
    require(ROOT == Path('/opt/royal-releases') / NAME and sys.argv[1:] in [['enable'], ['disable']], 'Unexpected invocation')
    enable = sys.argv[1] == 'enable'
    key = sys.stdin.readline().strip() if enable else None
    require(not enable or re.fullmatch('[a-f0-9]{64}', key), 'Missing mail key')
    manifest = read('install-manifest.json')
    require(set(manifest['support']) == SUPPORT and all(sha(f) == h for f,h in manifest['support'].items()), 'Support changed')
    spec = importlib.util.spec_from_file_location('auth_guard', ROOT / 'production-guard.py')
    guard = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(guard)
    guard.NAME, guard.ROOT = NAME, ROOT
    scope = read('scope.json')
    guard.SOURCES = set(scope['sourceUpdates']) | set(scope['backend'])
    guard.payload = lambda base: validate(base, guard, scope)
    base = guard.configure(ROOT)
    base.payload()
    try:
        with guard.publication_locks():
            base.payload()
            configure(base, enable, key)
    except guard.PublicationBusy:
        print('Publication busy', file=sys.stderr)
        sys.exit(75)
