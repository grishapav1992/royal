"""Publish the HEATWAVE catalog cover and the phone game title fix through the guarded client installer."""
import hashlib
import importlib.util
import json
from pathlib import Path
import re
import sys

sys.dont_write_bytecode = True
NAME = 'heatwave-cover-20261208-v1'
ROOT = Path(__file__).resolve().parent
SUPPORT = {'production-guard.py', 'overlay-base.py', 'snapshot-base.py', 'image_metadata.py',
           'runtime-inventory.cjs', 'quiesce.cjs', 'quiesce-base.cjs', 'financial_gate.py',
           'engine-build.py', 'scope.json'}


def require(value, message):
    if not value:
        raise RuntimeError(message)


def sha(name):
    path = ROOT / name
    require(path.is_file() and not path.is_symlink(), 'Unsafe release file: ' + name)
    return hashlib.sha256(path.read_bytes()).hexdigest()


def validate(base, production, scope):
    manifest, old = base.M, base.OLD
    require(manifest['release'] == NAME and manifest['addedGames'] == manifest['restoredGames'] == []
            and manifest['activeGames'] == scope['activeBefore'], 'Catalogue scope changed')
    require(base.CHANGES == scope['sourceUpdates'] and not base.SERVER_DELTA and 'index.html' in base.DELTA,
            'Unexpected release scope')
    require(old['program'] == old['preparedProgram'] and old['container']['image'] == old['preparedImage'],
            'Baseline differs')
    for name, key in [('deploy.py', 'helperSha256'), ('snapshot.py', 'snapshotSha256'),
                      ('release-manifest.json', 'releaseManifestSha256'), ('release-github.json', 'receiptSha256')]:
        require(sha(name) == manifest[key], 'Reviewed file differs: ' + name)
    for folder, files in [('source', base.CHANGES), ('dist-delta', base.DELTA), ('server-delta', {})]:
        require(base.inventory(ROOT / folder) == files, 'Payload differs: ' + folder)
        for name in files:
            base.safe_name(name)
    release = json.loads((ROOT / 'release-manifest.json').read_text())
    receipt = json.loads((ROOT / 'release-github.json').read_text())
    require(release['sourceCommit'] == receipt['sourceCommit'] == manifest['sourceCommit']
            and receipt['manifestSha256'] == manifest['releaseManifestSha256']
            and release['baseCommit'] == manifest['baseCommit'] == old['sourceCommit'], 'Unverified source')
    require(release['scope'] == 'application' and release['clean'] and release['build']['passed'], 'Unverified build')
    host = release['hostProjection']
    require(host == release['build']['hostProjection'] and host['productionCommit'] == manifest['baseCommit'],
            'Host projection differs')
    production.validate_inputs(base.CHANGES, host, old, set(scope['sourceUpdates']))
    expected = {path[5:]: digest for path, digest in release['files'].items()
                if path.startswith('dist/') and old['program'].get(path) != digest}
    require(base.DELTA == {**expected, **scope['media']} and not set(expected) & set(scope['media']),
            'Incomplete host delta')
    for name in base.DELTA:
        require(name == 'index.html' or ('dist/' + name not in old['program']
                and (name in scope['media'] or re.fullmatch(r'assets/[a-zA-Z0-9_-]+\.(?:js|css)', name))),
                'Unexpected client delta: ' + name)


def main():
    require(ROOT == Path('/opt/royal-releases') / NAME and sys.argv[1:] in
            [['release'], ['publish'], ['rollback']], 'Unexpected release path or operation')
    manifest = json.loads((ROOT / 'install-manifest.json').read_text())
    require(set(manifest['support']) == SUPPORT, 'Unexpected helper scope')
    for name, digest in manifest['support'].items():
        require(sha(name) == digest, 'Support file changed: ' + name)
    scope = json.loads((ROOT / 'scope.json').read_text())
    spec = importlib.util.spec_from_file_location('heatwave_cover_production_guard', ROOT / 'production-guard.py')
    production = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(production)
    production.ROOT, production.NAME = ROOT, NAME
    production.SOURCES = set(scope['sourceUpdates'])
    production.payload = lambda base: validate(base, production, scope)
    try:
        production.main()
    except production.PublicationBusy as error:
        print(json.dumps({'status': 'publication_busy', 'publicationLocksHeld': False, 'error': str(error)}), file=sys.stderr)
        sys.exit(75)


if __name__ == '__main__':
    main()
