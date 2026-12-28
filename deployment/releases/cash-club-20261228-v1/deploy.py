"""Publish the game server where matches with an opponent, gifts, experience and the club fine work with the money of the cashier."""
import hashlib
import importlib.util
import json
from pathlib import Path
import sys

sys.dont_write_bytecode = True
NAME = 'cash-club-20261228-v1'
ROOT = Path(__file__).resolve().parent
SUPPORT = {'production-guard.py', 'overlay-base.py', 'snapshot-base.py', 'image_metadata.py',
           'runtime-inventory.cjs', 'quiesce.cjs', 'quiesce-base.cjs', 'financial_gate.py',
           'engine-build.py', 'scope.json'}
SOURCES = {'server/LobbyRoom.ts',
           'server/admin/routes.ts',
           'server/caribbeanVoyage.ts',
           'server/cash/duels.ts',
           'server/cash/fines.ts',
           'server/cash/gifts.ts',
           'server/cash/index.ts',
           'server/cash/pairs.ts',
           'server/cash/play.ts',
           'server/cash/progress.ts',
           'server/cash/routes.ts',
           'server/cash/store.ts',
           'server/cash/view.ts',
           'server/clubFineRoutes.ts',
           'server/clubSanctions.ts',
           'server/cosmicCrew.ts',
           'server/dragonPathProgressRoutes.ts',
           'server/index.ts',
           'server/payments/client.ts',
           'server/progressionRoutes.ts',
           'server/promo/recipients.ts',
           'server/promo/routes.ts',
           'server/promo/store.ts',
           'server/pvp/balance-watch.ts',
           'server/pvp/virtual-service.ts',
           'server/support/assistant.ts',
           'src/legal/sections.ts',
           'src/shared/cashBalance.ts',
           'src/shared/cashClub.ts',
           'src/shared/chainGatewayAdmin.ts'}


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


def main():
    require(ROOT == Path('/opt/royal-releases') / NAME and sys.argv[1:] in
            [['check'], ['release'], ['publish'], ['rollback']], 'Unexpected release path or operation')
    manifest = json.loads((ROOT / 'install-manifest.json').read_text())
    require(set(manifest['support']) == SUPPORT, 'Unexpected helper scope')
    for name, digest in manifest['support'].items():
        require(sha(name) == digest, 'Support file changed: ' + name)
    scope = json.loads((ROOT / 'scope.json').read_text())
    spec = importlib.util.spec_from_file_location('cash_club_production_guard', ROOT / 'production-guard.py')
    production = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(production)
    production.ROOT, production.NAME = ROOT, NAME
    production.SOURCES = set(scope['sourceUpdates']) | set(scope['backend'])
    production.payload = lambda base: validate(base, production, scope)
    try:
        production.main()
    except production.PublicationBusy as error:
        print(json.dumps({'status': 'publication_busy', 'publicationLocksHeld': False, 'error': str(error)}), file=sys.stderr)
        sys.exit(75)


if __name__ == '__main__':
    main()
