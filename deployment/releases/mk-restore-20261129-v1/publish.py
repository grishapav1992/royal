"""Return the floor 2 fighting game to the original Mortal Kombat package that is still retained on the server.

The owner asked to keep the original Mortal Kombat. This installer restores the live module sources to the
production text of 636003b6 and points the module back at the retained immutable package 1.0.0-4842dcd3532d
through the standard publisher rollback. The host, its image, the backend and the database are not touched.
"""

from contextlib import ExitStack
from pathlib import Path
from types import SimpleNamespace
import fcntl
import hashlib
import importlib.util
import io
import json
import os
import subprocess
import sys
import tarfile

NAME = 'mk-restore-20261129-v1'
SLUG = GAME = 'mortal-kombat'
LIVE = Path('/opt/royal')
ROOT = Path('/opt/royal-releases') / NAME
MODULES = Path('/opt/royal-game-modules')
STATE = Path('/opt/royal-game-modules-state')
BACKUP = Path('/opt/royal-backups') / NAME
POINTER = MODULES / GAME / 'active.json'
CONTRACT = {'apiVersion': 1, 'rulesVersion': 2, 'progressVersion': 1}
RESTORED = {f'games/{SLUG}/{name}' for name in ('CombatUI.ts', 'combat.css', 'package.json', 'tsconfig.json')}
REMOVED = {f'games/{SLUG}/arena.ts'}
MIN_FREE = 5 * 1024**3
LOCKS = (ROOT.parent / 'themed-publish.lock', LIVE / '.client-presentation-deploy.lock', STATE / 'module.lock')
sys.dont_write_bytecode = True


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def safe(path):
    require(not any(part.is_symlink() for part in (path, *path.parents)), f'Unsafe path: {path}')
    return path


def sha(data):
    return hashlib.sha256(data).hexdigest()


def bytes_at(path):
    return safe(path).read_bytes()


def load_json(path):
    return json.loads(bytes_at(path))


def atomic(path, data):
    path = safe(path)
    partial = path.with_name(path.name + '.' + NAME + '.partial')
    with partial.open('xb') as stream:
        try:
            stream.write(data)
            stream.flush()
            os.fchmod(stream.fileno(), 0o644)
            os.fsync(stream.fileno())
            os.replace(partial, path)
        finally:
            partial.unlink(missing_ok=True)


def save(name, value):
    atomic(ROOT / name, (json.dumps(value, indent=2) + '\n').encode())


def command(args, timeout=180):
    return subprocess.check_output(args, text=True, stderr=subprocess.PIPE, timeout=timeout).strip()


def load_python(path, name):
    spec = importlib.util.spec_from_file_location(name, safe(path))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def stable(value):
    return {key: item for key, item in value.items() if key not in ('at', 'availableBytes')}


def same_inventory(actual, expected):
    different = sorted(key for key in stable(actual).keys() | stable(expected).keys()
                       if stable(actual).get(key) != stable(expected).get(key))
    require(not different, f'Unexpected production inventory changes: {different}')


def read_inputs():
    op = load_json(ROOT / 'operator.json')
    helpers = Path(op['helpersDir'])
    require(helpers.parent == ROOT.parent and set(op['helpers']) == {'snapshot.py', 'snapshot-base.py', 'image_metadata.py'},
            'Unexpected inventory helpers')
    pinned = {ROOT / 'publish.py': op['wrapperSha256'], ROOT / 'before.json': op['beforeSha256'],
              LIVE / 'scripts/game-module-release.py': op['publisherSha256'],
              **{helpers / name: digest for name, digest in op['helpers'].items()}}
    for path, digest in pinned.items():
        require(sha(bytes_at(path)) == digest, f'Reviewed input changed: {path}')
    require(set(op['restored']) == RESTORED and set(op['removed']) == REMOVED, 'Unexpected source scope')
    for name, digest in op['restored'].items():
        require(sha(bytes_at(ROOT / 'source' / name)) == digest, f'Unverified source: {name}')
    return op, helpers, load_json(ROOT / 'before.json')


def publish(op, helpers, before):
    snapshot = lambda: json.loads(command(['python3', str(helpers / 'snapshot.py')]))
    require(not (ROOT / 'published.json').exists() and not BACKUP.exists(), 'Publication already attempted')
    current = snapshot()
    same_inventory(current, before)
    require(current['container']['health'] == 'healthy', 'Host is unhealthy')
    require(current['moduleHost']['games'][GAME] == CONTRACT, 'Installed host does not support the original package')
    require(shutil_free() > MIN_FREE, 'Server disk reserve would be crossed')
    pointer_bytes = bytes_at(POINTER)
    previous_pointer = sha(pointer_bytes)
    require(previous_pointer == op['pointerBeforeSha256'] == before['moduleFiles'][str(POINTER)], 'Fight pointer changed since review')
    target = MODULES / GAME / 'versions' / op['version']
    publisher = load_python(LIVE / 'scripts/game-module-release.py', 'mk_restore_module_publisher')
    publisher.verify(target, CONTRACT, GAME)
    require(sha(bytes_at(target / 'manifest.json')) == op['manifestSha256'], 'Retained original package differs from review')

    old_sources = {}
    for name in sorted(RESTORED | REMOVED):
        old_sources[name] = bytes_at(LIVE / name)
        require(sha(old_sources[name]) == op['liveBefore'][name] == before['source'][name], f'Production source changed: {name}')
    BACKUP.mkdir(mode=0o700)
    saved = {**old_sources, 'active.json': pointer_bytes, 'host.json': bytes_at(STATE / 'host.json')}
    archive = BACKUP / 'source.tgz'
    with tarfile.open(archive, 'x:gz') as output:
        for name, contents in sorted(saved.items()):
            entry = tarfile.TarInfo(name)
            entry.size = len(contents)
            entry.mode = 0o600
            output.addfile(entry, io.BytesIO(contents))
    archive.chmod(0o600)
    with tarfile.open(archive) as source:
        require({entry.name: source.extractfile(entry).read() for entry in source} == saved, 'Source backup verification failed')
    image = before['container']['image']
    tag = 'royal-game:before-' + NAME
    command(['docker', 'tag', image, tag])
    require(load_python(helpers / 'image_metadata.py', 'mk_restore_image_check').image(tag) == image, 'Rollback image tag verification failed')
    backup = {'sourceArchive': str(archive), 'sha256': sha(bytes_at(archive)), 'bytes': archive.stat().st_size,
              'nightFightVersion': json.loads(pointer_bytes)['manifest'].split('/')[4], 'imageTag': tag, 'image': image}
    save('backup.json', backup)

    changed = []
    try:
        for name in sorted(RESTORED):
            atomic(LIVE / name, bytes_at(ROOT / 'source' / name))
            changed.append(name)
        for name in sorted(REMOVED):
            safe(LIVE / name).unlink()
            changed.append(name)
        result = publisher.run(SimpleNamespace(operation='rollback', version=op['version'], game=GAME, package=None,
                                               root=str(MODULES), state=str(STATE), expected_sha=previous_pointer))
        require(result['activeSha256'] == op['pointerAfterSha256'], 'Restored pointer differs from the original pointer')
        after = snapshot()
        source = {key: value for key, value in before['source'].items() if key not in REMOVED}
        source_lf = {key: value for key, value in before['sourceLF'].items() if key not in REMOVED}
        expected = {**before, 'source': {**source, **op['restored']}, 'sourceLF': {**source_lf, **op['restored']},
                    'moduleFiles': {**before['moduleFiles'], str(POINTER): op['pointerAfterSha256']}}
        same_inventory(after, expected)
        require(after['availableBytes'] > MIN_FREE, 'Server disk reserve crossed')
        save('after.json', after)
        record = {'published': True, 'release': NAME, 'sourceCommit': op['sourceCommit'], 'baseCommit': before['sourceCommit'],
                  'backup': backup, 'module': result, 'restoredVersion': op['version'],
                  'freeBefore': current['availableBytes'], 'freeAfter': after['availableBytes'],
                  'hostRestarted': False, 'databaseTouched': False, 'otherModulesPreserved': True,
                  'runtimeFilesPreserved': len(before['program']), 'servicesPreserved': len(before['services'])}
        save('published.json', record)
        return record
    except BaseException:
        current_pointer = sha(bytes_at(POINTER))
        if current_pointer != previous_pointer:
            require(current_pointer == op['pointerAfterSha256'], 'Unknown pointer state after failed publication')
            publisher.run(SimpleNamespace(operation='install', package=str(MODULES / GAME / 'versions' / backup['nightFightVersion']),
                                          game=GAME, root=str(MODULES), state=str(STATE), expected_sha=current_pointer, version=None))
            require(sha(bytes_at(POINTER)) == previous_pointer, 'Exact previous pointer was not restored')
        for name in reversed(changed):
            atomic(LIVE / name, old_sources[name])
        raise


def shutil_free():
    import shutil
    return shutil.disk_usage(MODULES).free


def main():
    require(Path(__file__).resolve() == ROOT / 'publish.py' and not sys.argv[1:], 'Unexpected installer invocation')
    op, helpers, before = read_inputs()
    with ExitStack() as stack:
        for path in LOCKS:
            stream = stack.enter_context(safe(path).open('a'))
            fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
        print(json.dumps(publish(op, helpers, before)))


if __name__ == '__main__':
    try:
        main()
    except BlockingIOError:
        print('A production publication lock is busy.', file=sys.stderr)
        sys.exit(75)
