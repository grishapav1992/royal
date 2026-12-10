"""Publish the Mira Bar layout, actions and autoplay: scoped host with new frames and the updated mira-bar package."""
import hashlib
import importlib.util
import json
from pathlib import Path
import re
import sys
from types import SimpleNamespace

sys.dont_write_bytecode = True
NAME = 'mira-bar-autoplay-20261210-v1'
ROOT = Path(__file__).resolve().parent
MODULES = Path('/opt/royal-game-modules')
SUPPORT = {'production-guard.py', 'overlay-base.py', 'snapshot-base.py', 'image_metadata.py',
           'runtime-inventory.cjs', 'quiesce.cjs', 'quiesce-base.cjs', 'financial_gate.py',
           'engine-build.py', 'publisher.py', 'scope.json'}


def require(value, message):
    if not value:
        raise RuntimeError(message)


def sha(file):
    require(file.is_file() and not file.is_symlink(), 'Unsafe release file: ' + str(file))
    return hashlib.sha256(file.read_bytes()).hexdigest()


def read(name):
    return json.loads((ROOT / name).read_bytes())


def load(name, file):
    spec = importlib.util.spec_from_file_location(name, ROOT / file)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def validate(base, scope, publisher):
    manifest, old = base.M, base.OLD
    game = scope['game']
    require(manifest['release'] == NAME and manifest['addedGames'] == manifest['restoredGames'] == []
            and manifest['activeGames'] == scope['activeBefore'] and game in scope['activeBefore'], 'Unexpected catalogue scope')
    require(base.CHANGES == scope['sources'] and not base.SERVER_DELTA, 'Unexpected source scope')
    require(old['preparedProgram'] == old['program'] and old['preparedImage'] == old['container']['image'], 'Baseline differs')
    for name, key in [('deploy.py', 'helperSha256'), ('snapshot.py', 'snapshotSha256'),
                      ('release-manifest.json', 'releaseManifestSha256'), ('release-github.json', 'receiptSha256'),
                      ('installer-github.json', 'installerReceiptSha256')]:
        require(sha(ROOT / name) == manifest[key], 'Reviewed file differs: ' + name)
    installer, release, receipt = [read(name) for name in ['installer-github.json', 'release-manifest.json', 'release-github.json']]
    require(re.fullmatch('[a-f0-9]{40}', installer['sourceCommit']) and re.fullmatch('[a-f0-9]{40}', installer['remoteMain'])
            and installer['applicationSourceCommit'] == manifest['sourceCommit']
            and installer['files'] == {'deploy.py': sha(ROOT / 'deploy.py')}, 'Installer source receipt differs')
    require(release['sourceCommit'] == receipt['sourceCommit'] == manifest['sourceCommit']
            and release['baseCommit'] == manifest['baseCommit'] == old['sourceCommit']
            and receipt['manifestSha256'] == manifest['releaseManifestSha256'], 'Release GitHub receipt differs')
    require(release['scope'] == 'application' and release['clean'] and release['build']['passed']
            and not release.get('backendProjection'), 'Release not verified')
    for folder, files in [('source', base.CHANGES), ('dist-delta', base.DELTA), ('server-delta', {})]:
        require(base.inventory(ROOT / folder) == files, 'Payload inventory differs: ' + folder)
        for name in files:
            base.safe_name(name)
    projection = release['hostProjection']
    require(projection == release['build']['hostProjection'] and projection['productionCommit'] == manifest['baseCommit'],
            'Projection evidence differs')
    inputs = projection['inputs']
    require(all(inputs.get(file) == digest for file, digest in scope['host'].items()), 'Reviewed input missing')
    for file, digest in inputs.items():
        require(digest in (scope['host'].get(file), old['source'].get(file), old['sourceLF'].get(file)), 'Foreign input: ' + file)
    expected = {path[5:]: digest for path, digest in release['files'].items()
                if path.startswith('dist/') and old['program'].get(path) != digest}
    require(base.DELTA == {**expected, **scope['media']} and 'index.html' in expected
            and not set(expected) & set(scope['media']), 'Unexpected client delta')
    for name in base.DELTA:
        require(name == 'index.html' or ('dist/' + name not in old['program'] and
                (name in scope['media'] or re.fullmatch(r'assets/[a-zA-Z0-9_-]+\.(?:js|css)', name))), 'Foreign asset: ' + name)
    # An update of a published game: same host contract, the live pointer is the one the package was prepared against.
    pointer = str(MODULES / game / 'active.json')
    package = manifest['package']
    require(old['moduleHost']['games'].get(game) == scope['contract'], 'Host contract of the game differs')
    require(old['moduleFiles'].get(pointer) == package['priorPointerSha256'] != package['pointerSha256'], 'Live pointer differs')
    prefix_on_server = str(MODULES / game / 'versions' / package['version']) + '/'
    require(not any(path.startswith(prefix_on_server) for path in old['moduleFiles']), 'Package version already present')
    require(release['packages'] == [{'gameId': game, 'version': package['version'],
            'pointer': 'module-dist/' + game + '/active.json'}], 'Unexpected built package')
    metadata, _ = publisher.verify(ROOT / 'package', scope['contract'], game)
    require(metadata['version'] == package['version'] and base.inventory(ROOT / 'package') == package['files'], 'Game package differs')
    prefix = 'module-dist/' + game + '/versions/' + package['version'] + '/'
    require(all(release['files'].get(prefix + file) == digest for file, digest in package['files'].items())
            and release['files'].get('module-dist/' + game + '/active.json') == package['pointerSha256'], 'Unverified package bytes')


def main():
    require(ROOT == Path('/opt/royal-releases') / NAME and sys.argv[1:] in [['release'], ['rollback']], 'Unexpected release operation')
    manifest, scope = read('install-manifest.json'), read('scope.json')
    require(set(manifest['support']) == SUPPORT, 'Support scope differs')
    for name, digest in manifest['support'].items():
        require(sha(ROOT / name) == digest, 'Support file differs: ' + name)
    guard = load('mira_bar_autoplay_production_guard', 'production-guard.py')
    guard.ROOT, guard.NAME = ROOT, NAME
    base = guard.configure(ROOT)
    publisher = load('mira_bar_autoplay_module_publisher', 'publisher.py')
    require(manifest['support']['publisher.py'] == base.OLD['source']['scripts/game-module-release.py'], 'Publisher differs from production')
    base.payload = lambda: validate(base, scope, publisher)
    game = scope['game']
    pointer = MODULES / game / 'active.json'
    saved_pointer = base.BACKUP / 'mira-bar-active.json'
    package = manifest['package']
    version = MODULES / game / 'versions' / package['version']
    versions = {str(version / file): digest for file, digest in package['files'].items()}
    prior_modules = base.OLD['moduleFiles']
    current_modules = {**prior_modules, **versions, str(pointer): package['pointerSha256']}
    contract = base.OLD['moduleHostContract']
    original_build, original_backup = base.build, base.backup_guard
    original_compose, original_settings, original_rollback = base.compose, base.settings, base.rollback
    module_installed = False
    rolling_back = False

    def prior_version():
        return json.loads(saved_pointer.read_bytes())['manifest'].split('/')[4]

    def verify_backup(built):
        original_backup(built)
        require(sha(saved_pointer) == package['priorPointerSha256'] == built['priorPointerBackupSha256'], 'Rollback pointer differs')
        publisher.verify(MODULES / game / 'versions' / prior_version(), scope['contract'], game)

    def build():
        result = original_build()
        require(sha(pointer) == package['priorPointerSha256'], 'Pointer changed before backup')
        base.atomic(pointer, saved_pointer)
        built = read('build-result.json')
        base.write('build-result.json', {**built, 'priorPointerBackupSha256': sha(saved_pointer)})
        return result

    def settings(state, recovery=False):
        modules = current_modules if module_installed else prior_modules
        require(state['moduleFiles'] == modules and state['moduleHostContract'] == contract, 'Unexpected module state')
        original_settings({**state, 'moduleFiles': prior_modules}, recovery=recovery)

    def compose(gate):
        nonlocal module_installed
        if not rolling_back:
            gate.check()
            require(sha(pointer) == package['priorPointerSha256'] and sha(base.HOST) == contract, 'Module baseline changed')
            result = publisher.run(SimpleNamespace(operation='install', game=game, package=ROOT / 'package',
                                                   root=MODULES, state=base.STATE, expected_sha=package['priorPointerSha256']))
            module_installed = True
            require(result['activeSha256'] == package['pointerSha256'], 'Installed pointer differs')
            base.write('module-result.json', result)
        return original_compose(gate)

    def rollback():
        nonlocal module_installed, rolling_back
        state = base.snapshot(recovery=True)
        module_installed = state['moduleFiles'] == current_modules
        settings(state, recovery=True)
        rolling_back = True
        original_gate = base.quiet_gate
        gate = original_gate()
        try:
            base.quiet_gate = lambda: gate
            result = original_rollback()
            if module_installed:
                require(sha(pointer) == package['pointerSha256'], 'Module changed before rollback')
                publisher.run(SimpleNamespace(operation='rollback', version=prior_version(), game=game,
                                              root=MODULES, state=base.STATE, expected_sha=package['pointerSha256']))
                require(sha(pointer) == package['priorPointerSha256'], 'Previous pointer was not restored')
                state = base.snapshot()
                require(state['moduleFiles'] == {**prior_modules, **versions}
                        and state['moduleHostContract'] == contract, 'Rollback module state differs')
            return result
        finally:
            base.quiet_gate = original_gate
            gate.close()

    base.build, base.backup_guard = build, verify_backup
    base.compose, base.settings, base.rollback = compose, settings, rollback
    base.payload()
    try:
        with guard.publication_locks():
            if sys.argv[1] == 'release':
                print(json.dumps(base.build()), flush=True)
                print(json.dumps(base.publish()), flush=True)
            else:
                print(json.dumps(base.rollback()), flush=True)
    except guard.PublicationBusy as error:
        print(json.dumps({'status': 'publication_busy', 'error': str(error)}), file=sys.stderr)
        sys.exit(75)


if __name__ == '__main__':
    main()
