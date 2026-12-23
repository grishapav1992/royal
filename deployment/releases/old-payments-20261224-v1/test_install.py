"""The installer of the payment service on a make-believe server: a busy server changes nothing, a stopped release can be undone, and only the settings of the removed providers go."""
import fcntl
import importlib.util
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import types
import unittest

FOLDER = Path(__file__).resolve().parent
OLD, NEW = 'sha256:old', 'sha256:new'
PROVIDER = '# keys\nNOWPAYMENTS_API_KEY=live\nNOWPAYMENTS_ENABLED=false\nPUBLIC_ORIGIN=https://royal.example\nTELEGRAM_BOT_TOKEN=token\nTELEGRAM_STARS_TRIAL=true\nTRYBIT_ENABLED=true\n'
ENVFILE = 'SITE_DOMAIN=royal.example\nNOWPAYMENTS_IPN_SECRET=old\nNOWPAYMENTS_SANDBOX_API_KEY=test\nCHAIN_GATEWAY_TRIAL_ACCOUNT_IDS=owner\n'
HELPERS = ['install.py', 'scope.json', 'runtime-inventory.cjs', 'quiesce.cjs', 'financial_gate.py']


class GateError(RuntimeError):
    pass


class Server:
    """Docker, the gate and the disk of the server, as far as install.py uses them."""

    def __init__(self, root):
        spec = importlib.util.spec_from_file_location('install', FOLDER / 'install.py')
        self.i = i = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(i)
        self.root, self.matches, self.fails, self.calls = root, False, None, []
        self.images = {'royal-payments:latest': OLD}
        self.programs = {OLD: {'dist-server/payments.js': i.BASE_BUNDLE}}
        self.payment, self.caddy, self.game, self.files, self.reserves = OLD, None, 'game-1', ['compose.yaml'], []
        i.LIVE, i.ROOT, i.BACKUP = root / 'opt/royal', root / 'opt/royal-releases' / i.NAME, root / 'opt/royal-backups' / i.NAME
        for path in [i.LIVE, i.ROOT, i.BACKUP.parent]:
            path.mkdir(parents=True)
        i.PROVIDER, i.ENVFILE = root / 'opt/secrets/provider.env', i.LIVE / '.env'
        for path, text in [(i.PROVIDER, PROVIDER), (i.ENVFILE, ENVFILE)]:
            self.write(path, text)
            path.chmod(0o600)
        self.env = self.compose_env()
        i.Path = lambda *parts: root / 'opt/royal-releases' if parts == ('/opt/royal-releases',) else Path(*parts)
        i.capacity, i.time = lambda: None, types.SimpleNamespace(time=lambda: 1.0, time_ns=self.stamp, sleep=lambda _: None)
        i.run, i.snapshot, i.financial_gate = self.run, self.snapshot, self.gate
        i.subprocess = types.SimpleNamespace(run=lambda args, **_: types.SimpleNamespace(returncode=0, stdout=json.dumps(
            self.containers() if args[2] == 'royal-payments-1' else [{'Id': self.game}, *self.containers()])))
        for name, text in {'server/payments/app.ts': 'old app', 'server/payments/telegram-stars.ts': 'stars', 'server/other.ts': 'other', 'src/shared/x.ts': 'x', i.CADDY: 'site\n' + i.BLOCK}.items():
            self.write(i.LIVE / name, text)
        self.stamps = 0
        self.reload()
        self.before = self.snapshot()
        self.package()

    def stamp(self):
        self.stamps += 1
        return self.stamps

    def compose_env(self):
        return dict(line.split('=', 1) for line in self.i.PROVIDER.read_text().splitlines() if '=' in line and not line.startswith('#'))

    @staticmethod
    def write(path, text):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)

    def package(self):
        i = self.i
        new = {'server/payments/app.ts': 'new app', 'server/chain-gateway/added.ts': 'added'}
        for name, text in new.items():
            self.write(i.ROOT / 'source' / name, text)
        self.write(i.ROOT / 'payments.js', 'new program')
        self.write(i.ROOT / 'Caddyfile', 'site\n')
        changed = {name: i.sha(i.ROOT / 'source' / name) for name in new}
        bases = {name: self.before['source'].get(name) for name in new}
        removed = {name: self.before['source'][name] for name in ['server/payments/telegram-stars.ts']}
        for name in HELPERS:
            self.write(i.ROOT / name, json.dumps({'changed': changed, 'bases': bases, 'removed': removed}) if name == 'scope.json' else name)
        i.save(i.ROOT / 'installer-github.json', {'sourceCommit': 'c' * 40, 'onOriginMain': True, 'projectionSha256': 'p'})
        i.save(i.ROOT / 'install-manifest.json', {'release': i.NAME, 'sourceCommit': 'c' * 40, 'projectionSha256': 'p', 'changed': changed, 'bases': bases, 'removed': removed,
            'baseBundle': i.BASE_BUNDLE, 'payments': i.sha(i.ROOT / 'payments.js'), 'externalImports': ['express', 'pg', 'node:fs'], 'caddy': i.sha(i.ROOT / 'Caddyfile'),
            'before': self.before, 'helpers': {name: i.sha(i.ROOT / name) for name in HELPERS}})
        self.programs[NEW] = {'dist-server/payments.js': i.sha(i.ROOT / 'payments.js')}

    def reload(self):
        self.caddy = (self.i.LIVE / self.i.CADDY).read_text()

    def containers(self):
        labels = {'com.docker.compose.project.config_files': ','.join(self.files)}
        return [{'Id': 'pay-' + self.payment, 'Image': self.payment, 'Config': {'Env': [], 'Labels': labels}, 'State': {'Health': {'Status': 'healthy'}}}] if self.payment else []

    def gate(self, reserve=None):
        self.reserves.append(reserve)
        return Gate(self)

    def snapshot(self, same=True):
        i = self.i
        i.inspect_services(same)
        i.require(self.payment, 'Payment service unhealthy')
        source = {folder + '/' + name: value for folder in ['server', 'src'] for name, value in i.inventory(i.LIVE / folder).items()}
        source[i.CADDY] = i.sha(i.LIVE / i.CADDY)
        same = {key: key for key in ['moduleFiles', 'hostContract', 'paymentRuntime', 'paymentProcessHash', 'dependencies']}
        words = lambda rows: i.digest(json.dumps(rows, sort_keys=True).encode())
        same.update(settings={str(path): i.sha(path) for path in [i.PROVIDER, i.ENVFILE]}, paymentEnvironmentHash=words(self.env),
                    paymentEnvironmentKept=words({key: value for key, value in self.env.items() if not i.OLD_SETTINGS.match(key)}),
                    oldSettings=sorted(key for key in self.env if i.OLD_SETTINGS.match(key)))
        return {**same, 'compose': self.files, 'source': source, 'sourceLF': source, 'caddy': (i.LIVE / i.CADDY).read_text(), 'prepared': self.images['royal-payments:latest'],
                'services': {'/royal-payments-1': {'id': 'pay-' + self.payment, 'image': self.payment}, '/royal-game-1': {'id': self.game, 'image': 'game'}},
                'programs': {'royal-game-1': {'index.js': 'game'}, 'royal-payments-1': self.programs[self.payment]}}

    def run(self, args, **_):
        text = ' '.join(args)
        if text.startswith('docker tag'):
            self.images[args[3]] = self.images.get(args[2], args[2])
        elif text.startswith('docker build'):
            self.images[args[4]] = NEW
        elif text.startswith('docker image inspect') and '--format' in args:
            return self.images[args[3]]
        elif text.startswith('docker image inspect'):
            config = {'Labels': {'org.opencontainers.image.revision': 'c' * 40}}
            return json.dumps([{'Config': config, 'RootFS': 'layers'} for _ in args[3:]])
        elif text.startswith('docker run'):
            return json.dumps(self.programs[NEW])
        elif text.startswith('docker ps'):
            return ' '.join([self.game, *(row['Id'] for row in self.containers())])
        else:
            raise AssertionError(text)
        return ''

    def state(self):
        return {'live': self.snapshot(False) if self.payment else None, 'caddy': self.caddy}


class Gate:
    def __init__(self, server):
        self.server, self.held = server, False

    def acquire(self):
        if self.server.matches:
            raise GateError('Financial gate reported an error')
        self.held = True

    def run(self, args, **kwargs):
        server, text = self.server, ' '.join(map(str, args))
        assert self.held
        word = next((word for word in ['snapshot-', 'backup-payments', 'validate', 'docker tag', 'reload', ' up ', 'docker inspect'] if word in text), None)
        server.calls.append(word)
        if word == server.fails:
            if word == ' up ':
                # Compose has already taken the old container away.
                server.payment = None
            raise GateError('Supervised command failed: ' + word)
        if word == 'snapshot-':
            return json.dumps(server.i.OPERATIONS[args[-1]]())
        if word == 'backup-payments':
            path = server.i.BACKUP / 'payments.dump'
            assert not path.exists()
            path.write_text('money')
        elif word == 'docker tag':
            server.run(args)
        elif word == 'reload':
            server.reload()
        elif word == ' up ':
            server.env = server.compose_env()
            server.payment, server.files = server.images['royal-payments:latest'], [args[n + 1] for n, word in enumerate(args) if word == '-f']
        elif word == 'docker inspect':
            return json.dumps(server.containers())
        return ''

    def confirm(self):
        assert self.held

    check = confirm

    def release(self):
        self.held = False

    def close(self):
        self.held = False


class Install(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.server = Server(Path(folder.name))
        self.i, self.before = self.server.i, self.server.state()

    def exists(self, name):
        return (self.i.ROOT / name).exists()

    def test_release_and_rollback(self):
        i = self.i
        self.assertTrue(i.release()['published'])
        self.assertEqual((self.server.payment, self.server.caddy), (NEW, 'site\n'))
        self.assertEqual((i.LIVE / 'server/chain-gateway/added.ts').read_text(), 'added')
        self.assertFalse((i.LIVE / 'server/payments/telegram-stars.ts').exists())
        self.assertEqual(i.PROVIDER.read_text(), '# keys\nPUBLIC_ORIGIN=https://royal.example\n')
        self.assertEqual(i.ENVFILE.read_text(), 'SITE_DOMAIN=royal.example\nNOWPAYMENTS_SANDBOX_API_KEY=test\nCHAIN_GATEWAY_TRIAL_ACCOUNT_IDS=owner\n')
        self.assertEqual(self.server.env, {'PUBLIC_ORIGIN': 'https://royal.example'})
        self.assertEqual([path.stat().st_mode & 0o777 for path in [i.PROVIDER, i.ENVFILE, *sorted((i.BACKUP / 'private-config').iterdir()), i.BACKUP / 'private-config', i.BACKUP]], [0o600] * 4 + [0o700] * 2)
        self.assertEqual((i.BACKUP / 'private-config/provider.env').read_text(), PROVIDER, 'the only copy of the keys')
        published = (i.ROOT / 'published.json').read_text()
        self.assertEqual(json.loads(published)['removedSettings'], ['NOWPAYMENTS_API_KEY', 'NOWPAYMENTS_ENABLED', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_STARS_TRIAL', 'TRYBIT_ENABLED'])
        self.assertNotIn('live', published)
        with self.assertRaisesRegex(RuntimeError, 'already published'):
            i.release()
        self.assertEqual(i.rollback()['changedByOthers'], [])
        self.assertEqual(self.server.state(), self.before)
        self.assertFalse((i.LIVE / 'server/chain-gateway/added.ts').exists())
        self.assertFalse(self.exists('published.json') or i.BACKUP.exists())
        self.assertEqual([path.read_text() for path in i.BACKUP.parent.glob('*rolled-back*/payments.dump')], ['money'], 'the financial copy is kept')
        with self.assertRaisesRegex(RuntimeError, 'Nothing of this release'):
            i.rollback()
        self.assertTrue(i.release()['published'], 'and it can be installed again')

    def test_a_paid_match_or_a_failure_before_the_first_change_leaves_the_package_usable(self):
        i = self.i
        self.server.matches = True
        with self.assertRaisesRegex(i.Busy, 'did not pause'):
            i.release()
        self.server.matches = False
        for word in ['validate', 'backup-payments']:
            self.server.fails = word
            with self.assertRaisesRegex(GateError, 'failed'):
                i.release()
            self.assertEqual(self.server.state(), self.before)
            self.assertFalse(self.exists('recovery-required.json'))
        # Stopped right after the financial copy: the next attempt makes a new one.
        (i.BACKUP / 'payments.dump').write_text('of an earlier attempt')
        self.server.fails = None
        self.assertTrue(i.release()['published'])
        self.assertEqual((i.BACKUP / 'payments.dump').read_text(), 'money')

    def test_a_release_that_stops_halfway_is_undone_by_the_rollback(self):
        i = self.i
        for word in ['docker tag', ' up ', 'reload']:
            self.server.fails = word
            with self.assertRaisesRegex(GateError, 'failed'):
                i.release()
            self.assertNotEqual(self.server.state(), self.before)
            self.assertTrue(json.loads((i.ROOT / 'recovery-required.json').read_text())['mutated'])
            with self.assertRaisesRegex(RuntimeError, 'rollback'):
                i.release()
            # The rollback itself may stop as well, and is then repeated.
            with self.assertRaisesRegex(GateError, 'failed'):
                i.rollback()
            self.server.fails = None
            i.rollback()
            self.assertEqual(self.server.state(), self.before, word)
            self.assertFalse(self.exists('recovery-required.json'))

    def test_the_game_server_may_have_been_released_and_rolled_back_in_between(self):
        i = self.i
        i.release()
        self.server.game = 'game-2'
        with self.assertRaisesRegex(RuntimeError, 'protected persistent service'):
            i.OPERATIONS['snapshot-unlocked']()
        self.assertTrue(i.rollback()['rolledBack'])
        self.assertEqual(i.OPERATIONS['snapshot']()['services']['/royal-game-1']['id'], 'game-2', 'a new attempt starts from a new snapshot')

    def test_a_write_cut_short_never_blocks_the_rollback(self):
        i, real = self.i, self.i.shutil.copyfileobj

        class Cut(BaseException):
            pass
        for rolling_back in [False, True]:
            for number in range(1, 5):
                if rolling_back:
                    i.release()
                left = [number]

                def copy(reader, writer):
                    left[0] -= 1
                    if left[0]:
                        return real(reader, writer)
                    writer.write(reader.read()[:3])
                    writer.flush()
                    raise Cut()
                i.shutil.copyfileobj = copy
                try:
                    with self.assertRaises(Cut):
                        (i.rollback if rolling_back else i.release)()
                except AssertionError:
                    # The release writes two sources and Caddy, the rollback the changed and the removed source and Caddy.
                    self.assertEqual(number, 4)
                    i.shutil.copyfileobj = real
                    if not rolling_back:
                        i.rollback()
                    continue
                finally:
                    i.shutil.copyfileobj = real
                i.rollback()
                self.assertEqual(self.server.state(), self.before, (rolling_back, number))

    def test_the_rollback_keeps_the_settings_others_added_and_needs_little_space(self):
        i = self.i
        i.release()
        self.server.files = ['compose.yaml', 'compose.later.yaml']
        self.assertEqual(i.rollback()['changedByOthers'], ['compose'])
        self.assertEqual(self.server.files, ['compose.yaml', 'compose.later.yaml'])
        self.assertLess(self.server.reserves[-1], 100 * 1024**2)
        self.assertEqual(self.server.reserves[0], None, 'a release keeps the usual reserve')

    def test_the_rollback_brings_the_old_settings_back_into_files_others_changed_since(self):
        i = self.i
        i.release()
        i.ENVFILE.write_text('SITE_DOMAIN=royal.example\nNOWPAYMENTS_SANDBOX_API_KEY=test\n')
        i.rollback()
        self.assertEqual(i.ENVFILE.read_text(), 'SITE_DOMAIN=royal.example\nNOWPAYMENTS_SANDBOX_API_KEY=test\nNOWPAYMENTS_IPN_SECRET=old\n')
        self.assertEqual(i.PROVIDER.read_text(), PROVIDER)

    def test_the_clean_up_of_old_releases_never_takes_the_only_copy_of_the_old_keys(self):
        i = self.i
        i.release()
        path = FOLDER.parents[1] / 'maintenance/cleanup-release-history.py'
        spec = importlib.util.spec_from_file_location('cleanup', path)
        cleanup = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(cleanup)
        cleanup.RELEASES, cleanup.BACKUPS = i.ROOT.parent, i.BACKUP.parent
        cleanup.ROOTS = roots = (cleanup.RELEASES, cleanup.BACKUPS)
        cleanup.PRESERVED_COMMITS, cleanup.HISTORY_LEDGER = self.server.root / 'commits.json', self.server.root / 'ledger.json'
        cleanup.active_release_paths, cleanup.referenced_images = lambda: set(), lambda: set()
        cleanup.PRESERVED_COMMITS.write_text(json.dumps({'commits': ['c' * 40]}))
        real = cleanup.deletion_candidates
        cleanup.deletion_candidates = lambda keep, protected=(): real(keep, roots, protected)
        for item in [*i.ROOT.parent.rglob('*'), *i.BACKUP.parent.rglob('*')]:
            os.utime(item, (1, 1))
        for row in cleanup.safe_history_candidates([])[0]:
            cleanup.remove_entry(row, [], roots)
        self.assertFalse((i.ROOT / 'payments.js').exists(), 'the clean-up did its work')
        self.assertEqual([(i.BACKUP / 'private-config' / name).read_text() for name in ['provider.env', '.env']], [PROVIDER, ENVFILE])

    def test_an_old_setting_from_another_file_stops_the_release_before_it_changes_anything(self):
        i, real = self.i, self.server.compose_env
        self.server.env = {**real(), 'TRYBIT_SHOP_ID': 'from another Compose file'}
        (i.ROOT / 'install-manifest.json').unlink()
        self.server.before = self.server.snapshot()
        self.server.package()
        before = self.server.state()
        with self.assertRaisesRegex(RuntimeError, 'from elsewhere'):
            i.release()
        self.assertEqual((self.server.state(), i.BACKUP.exists()), (before, False))

    def test_a_setting_that_does_not_reach_the_service_or_a_removed_source_others_changed_stops_the_release(self):
        i = self.i
        (i.LIVE / 'server/payments/telegram-stars.ts').write_text('changed by others')
        with self.assertRaisesRegex(RuntimeError, 'Production changed since review'):
            i.release()
        (i.LIVE / 'server/payments/telegram-stars.ts').write_text('stars')
        real = self.server.compose_env
        self.server.compose_env = lambda: {**real(), 'TRYBIT_ENABLED': 'true'}
        with self.assertRaisesRegex(RuntimeError, 'Settings of the service differ'):
            i.release()
        self.server.compose_env = real
        i.rollback()
        self.assertEqual(self.server.state(), self.before)

    def test_a_later_caddy_configuration_is_not_overwritten(self):
        i = self.i
        i.release()
        (i.LIVE / i.CADDY).write_text('site\nanother route\n')
        with self.assertRaisesRegex(RuntimeError, 'later Caddy configuration'):
            i.rollback()
        self.assertEqual((i.LIVE / i.CADDY).read_text(), 'site\nanother route\n')

    def test_an_interrupted_copy_of_the_sources_is_not_taken_for_a_complete_one(self):
        i = self.i
        real = i.tarfile.open

        def full(*_):
            raise OSError('No space left on device')
        i.tarfile = types.SimpleNamespace(open=full)
        with self.assertRaisesRegex(OSError, 'No space'):
            i.release()
        self.assertFalse(i.BACKUP.exists())
        i.tarfile = types.SimpleNamespace(open=real)
        self.assertTrue(i.release()['published'])

    def test_the_rollback_never_undoes_work_of_a_later_release(self):
        i = self.i
        i.release()
        released = self.server.state()
        (i.LIVE / 'server/other.ts').write_text('the game server of the cashier')
        with self.assertRaisesRegex(RuntimeError, 'roll the game server back first.*server/other.ts'):
            i.rollback()
        (i.LIVE / 'server/other.ts').write_text('other')
        (i.LIVE / 'server/new.ts').write_text('someone else')
        with self.assertRaisesRegex(RuntimeError, 'server/new.ts'):
            i.rollback()
        (i.LIVE / 'server/new.ts').unlink()
        self.server.images['royal-payments:latest'] = 'sha256:later'
        with self.assertRaisesRegex(RuntimeError, 'later payment image'):
            i.rollback()
        self.server.images['royal-payments:latest'], self.server.payment = NEW, 'sha256:later'
        self.server.programs['sha256:later'] = {}
        with self.assertRaisesRegex(RuntimeError, 'later payment program'):
            i.rollback()
        self.server.payment = NEW
        self.assertEqual(self.server.state(), released)

    def test_a_held_lock_is_told_apart_from_a_failure(self):
        """The real program with the real locks, in a folder of its own."""
        root = self.server.root / 'locks'
        for name in ['royal-releases', 'royal', 'royal-game-modules-state']:
            (root / name).mkdir(parents=True)
        script = root / 'install.py'
        script.write_text(re.sub(r"'/opt/(royal[^']*)'", lambda found: repr(str(root / found[1])), (FOLDER / 'install.py').read_text()))
        for name in ['royal-releases/themed-publish.lock', 'royal/.client-presentation-deploy.lock', 'royal-game-modules-state/module.lock']:
            for operation in ['snapshot', 'release', 'rollback']:
                with (root / name).open('a') as other:
                    fcntl.flock(other, fcntl.LOCK_EX)
                    done = subprocess.run(['python3', str(script), operation], capture_output=True, text=True)
                self.assertEqual((done.returncode, json.loads(done.stderr)['status']), (75, 'publication_busy'), done.stderr)


if __name__ == '__main__':
    unittest.main()
