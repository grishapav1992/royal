"""Publish the game server whose assistant offers an operator only for a problem of the player.

The guarded installer stays as it is. Only the base of the new image differs: a one-layer copy of the running image,
because Docker refuses one more layer on the old one. flatten.py proved that the copy has the same files and settings.
"""
import hashlib
import importlib.util
import json
from pathlib import Path
import sys

sys.dont_write_bytecode = True
NAME = 'support-scope-20261227-v2'
ROOT = Path(__file__).resolve().parent
SUPPORT = {'production-guard.py', 'overlay-base.py', 'snapshot-base.py', 'image_metadata.py',
           'runtime-inventory.cjs', 'quiesce.cjs', 'quiesce-base.cjs', 'financial_gate.py',
           'engine-build.py', 'scope.json', 'flatten.py', 'flat.json'}
SOURCES = {'server/support/assistant.ts'}


def require(value, message):
    if not value:
        raise RuntimeError(message)


def sha(name):
    path = ROOT / name
    require(path.is_file() and not path.is_symlink(), 'Unsafe release file: ' + name)
    return hashlib.sha256(path.read_bytes()).hexdigest()


def validate(base, production, scope):
    manifest, old = base.M, base.OLD
    changes = {**scope['sourceUpdates'], **scope['backend']}
    require(manifest['release'] == NAME and manifest['addedGames'] == manifest['restoredGames'] == []
            and manifest['activeGames'] == scope['activeBefore'], 'Catalogue scope changed')
    require(base.CHANGES == changes and set(base.SERVER_DELTA) == {'index.js'} and not base.DELTA and not scope['sourceUpdates'],
            'Unexpected release scope')
    require(old['program'] == old['preparedProgram'] and old['container']['image'] == old['preparedImage'],
            'Baseline differs')
    for name, key in [('deploy.py', 'helperSha256'), ('snapshot.py', 'snapshotSha256'),
                      ('release-manifest.json', 'releaseManifestSha256'), ('release-github.json', 'receiptSha256')]:
        require(sha(name) == manifest[key], 'Reviewed file differs: ' + name)
    for folder, files in [('source', base.CHANGES), ('dist-delta', base.DELTA), ('server-delta', base.SERVER_DELTA)]:
        require(base.inventory(ROOT / folder) == files, 'Payload differs: ' + folder)
        for name in files:
            base.safe_name(name)
    release = json.loads((ROOT / 'release-manifest.json').read_text())
    receipt = json.loads((ROOT / 'release-github.json').read_text())
    require(release['sourceCommit'] == receipt['sourceCommit'] == manifest['sourceCommit']
            and receipt['manifestSha256'] == manifest['releaseManifestSha256']
            and release['baseCommit'] == manifest['baseCommit'] == old['sourceCommit'], 'Unverified source')
    require(release['scope'] == receipt['scope'] == 'backend' and release['clean'] and release['build']['passed'], 'Unverified build')
    require(not release.get('hostProjection') and not any(p.startswith('dist/') for p in release['files']),
            'Unexpected client inputs or outputs')
    require(set(changes) == SOURCES, 'Unexpected sources')
    backend = release['backendProjection']
    require(backend == release['build']['backendProjection'] and backend['productionCommit'] == manifest['baseCommit'],
            'Backend projection differs')
    require(backend['entries'] == ['server/index.ts']
            and backend['output'] == {'path': 'dist-server/index.js', 'sha256': base.SERVER_DELTA['index.js']}
            and release['files']['dist-server/index.js'] == base.SERVER_DELTA['index.js'], 'Backend bytes differ')
    production.validate_inputs(base.CHANGES, backend, old, set(scope['backend']),
                               {**scope['backendPreserved'], **scope['backendBuildInputs']})


def load(name, file):
    spec = importlib.util.spec_from_file_location(name, ROOT / file)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def flat_copy(production, parent):
    """The reviewed proof must describe exactly the two images that are on this host now."""
    proof = json.loads((ROOT / 'flat.json').read_text())
    settings = load('support_flatten', 'flatten.py').SETTINGS
    require(proof['parent'] == parent and proof['toolSha256'] == sha('flatten.py'), 'The one-layer copy belongs to another image')
    old, new = production.inspect(parent), production.inspect(proof['image'])
    require(old['RootFS']['Layers'] == proof['parentLayers'] and new['RootFS']['Layers'] == proof['layers']
            and len(proof['layers']) == 1, 'Layers differ from the proof')
    for key in settings:
        require((old['Config'].get(key) or None) == (new['Config'].get(key) or None), 'Setting of the copy differs: ' + key)
    return proof


def on_flat_copy(production):
    """Build on the verified copy, and require its layer, in place of the old ones, under the new image."""
    original = production.configure

    def configure():
        base = original()
        if sys.argv[1] not in ['check', 'release']:
            return base
        parent, run = base.OLD['preparedImage'], base.run
        proof = flat_copy(production, parent)

        def stage(args, **kwargs):
            require(args == ['docker', 'build', '--pull=false', '-t', 'royal-game:' + NAME, '.']
                    and kwargs.get('cwd') == ROOT / 'runtime-context', 'Unreviewed image build')
            flat_copy(production, parent)
            files = {'server-delta/' + name: 'dist-server/' + name for name in base.SERVER_DELTA}
            candidate = load('support_engine_build', 'engine-build.py').build(ROOT, proof['image'], 'royal-game', NAME, base.M['sourceCommit'], files)
            kwargs['stdout'].write(json.dumps({'candidate': candidate, 'flatCopy': proof['image'], 'applicationExecuted': False}) + '\n')

        def inspect(args, **kwargs):
            if args[:3] == ['docker', 'image', 'inspect'] and len(args) == 5 and args[3] == parent:
                rows = json.loads(run(args, **kwargs))
                require(len(rows[1]['RootFS']['Layers']) == 2, 'Unexpected layers of the new image')
                rows[0]['RootFS'] = {'Layers': proof['layers']}
                return json.dumps(rows)
            return run(args, **kwargs)

        base.subprocess.run, base.run = stage, inspect
        return base

    production.configure = configure


def main():
    require(ROOT == Path('/opt/royal-releases') / NAME and sys.argv[1:] in
            [['check'], ['release'], ['publish'], ['rollback']], 'Unexpected release path or operation')
    manifest = json.loads((ROOT / 'install-manifest.json').read_text())
    require(set(manifest['support']) == SUPPORT, 'Unexpected helper scope')
    for name, digest in manifest['support'].items():
        require(sha(name) == digest, 'Support file changed: ' + name)
    scope = json.loads((ROOT / 'scope.json').read_text())
    production = load('review_fixes_production_guard', 'production-guard.py')
    production.ROOT, production.NAME = ROOT, NAME
    production.SOURCES = set(scope['sourceUpdates']) | set(scope['backend'])
    production.payload = lambda base: validate(base, production, scope)
    on_flat_copy(production)
    try:
        production.main()
    except production.PublicationBusy as error:
        print(json.dumps({'status': 'publication_busy', 'publicationLocksHeld': False, 'error': str(error)}), file=sys.stderr)
        sys.exit(75)


if __name__ == '__main__':
    main()
