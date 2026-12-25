"""The installer of the payment service on a make-believe server: a busy server changes nothing, a stopped release can be undone, and settings the new program refuses stop it before anything changes."""
import fcntl
import importlib.util
import json
from pathlib import Path
import re
import subprocess
import tempfile
import types
import unittest

FOLDER = Path(__file__).resolve().parent
OLD, NEW = 'sha256:old', 'sha256:new'
SETTINGS = (FOLDER.parent / 'cashier-test-20261223-v1/compose.cashier-test.yaml').read_text()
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
        self.payment, self.game, self.files, self.reserves = OLD, 'game-1', ['compose.yaml'], []
        i.LIVE, i.ROOT, i.BACKUP = root / 'opt/royal', root / 'opt/royal-releases' / i.NAME, root / 'opt/royal-backups' / i.NAME
        i.CASHIER_SWITCH = root / 'opt/royal-backups/cashier-live/running.json'
        for path in [i.LIVE, i.ROOT, i.BACKUP.parent]:
            path.mkdir(parents=True)
        self.settings = i.LIVE / 'compose.cashier-test.yaml'
        self.write(self.settings, SETTINGS)
        self.env = self.compose_env()
        self.said = {'environment': 'test', 'payoutsOpen': False, 'networks': [{'id': 'base-sepolia'}]}
        i.Path = lambda *parts: root / 'opt/royal-releases' if parts == ('/opt/royal-releases',) else Path(*parts)
        i.capacity, i.time = lambda: None, types.SimpleNamespace(time=lambda: 1.0, time_ns=self.stamp, sleep=lambda _: None)
        i.run, i.snapshot, i.financial_gate = self.run, self.snapshot, self.gate
        i.subprocess = types.SimpleNamespace(DEVNULL=None, SubprocessError=subprocess.SubprocessError, run=lambda args, **_: types.SimpleNamespace(returncode=0, stdout=json.dumps(
            [] if args[1] == 'rm' else self.containers() if args[2] == 'royal-payments-1' else [{'Id': self.game}, *self.containers()])))
        for name, text in {'server/payments/app.ts': 'old app', 'server/other.ts': 'other', 'src/shared/x.ts': 'x', i.CADDY: 'site\n'}.items():
            self.write(i.LIVE / name, text)
        self.stamps = 0
        self.before = self.snapshot()
        self.package()

    def stamp(self):
        self.stamps += 1
        return self.stamps

    def compose_env(self):
        block = self.settings.read_text().split('  payments:\n    environment:\n')[1].split('    secrets:')[0]
        return dict(line.strip().replace('"', '').split(': ', 1) for line in block.splitlines() if not line.strip().startswith('#'))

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
        changed = {name: i.sha(i.ROOT / 'source' / name) for name in new}
        bases = {name: self.before['source'].get(name) for name in new}
        for name in HELPERS:
            self.write(i.ROOT / name, json.dumps({'changed': changed, 'bases': bases}) if name == 'scope.json' else name)
        i.save(i.ROOT / 'installer-github.json', {'sourceCommit': 'c' * 40, 'onOriginMain': True, 'projectionSha256': 'p'})
        i.save(i.ROOT / 'install-manifest.json', {'release': i.NAME, 'sourceCommit': 'c' * 40, 'projectionSha256': 'p', 'changed': changed, 'bases': bases,
            'baseBundle': i.BASE_BUNDLE, 'payments': i.sha(i.ROOT / 'payments.js'), 'externalImports': ['express', 'pg', 'node:fs'],
            'before': self.before, 'helpers': {name: i.sha(i.ROOT / name) for name in HELPERS}})
        self.programs[NEW] = {'dist-server/payments.js': i.sha(i.ROOT / 'payments.js')}

    def containers(self):
        labels = {'com.docker.compose.project.config_files': ','.join(self.files)}
        return [{'Id': 'pay-' + self.payment, 'Image': self.payment, 'Config': {'Env': [name + '=' + value for name, value in self.env.items()], 'Labels': labels}, 'State': {'Health': {'Status': 'healthy'}}}] if self.payment else []

    def gate(self, reserve=None):
        self.reserves.append(reserve)
        return Gate(self)

    def snapshot(self, same=True):
        i = self.i
        i.inspect_services(same)
        i.require(self.payment, 'Payment service unhealthy')
        source = {folder + '/' + name: value for folder in ['server', 'src'] for name, value in i.inventory(i.LIVE / folder).items()}
        same = {key: key for key in ['moduleFiles', 'hostContract', 'paymentRuntime', 'paymentProcessHash', 'dependencies']}
        words = lambda rows: i.digest(json.dumps(rows, sort_keys=True).encode())
        same.update(settings={str(path): i.sha(path) for path in [self.settings, i.LIVE / i.CADDY]}, paymentEnvironmentHash=words(self.env))
        return {**same, 'compose': self.files, 'source': source, 'sourceLF': source, 'prepared': self.images['royal-payments:latest'],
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
        elif text.startswith('docker compose') and '--check-settings' in text:
            assert 'PGPORT=1' in text and text.index('-f compose.yaml') < text.index('candidate.yaml')
            if self.said is None:
                raise subprocess.CalledProcessError(1, args)
            return 'a line of docker\n' + json.dumps(self.said)
        elif text.startswith('docker run'):
            return json.dumps(self.programs[NEW])
        elif text.startswith('docker ps'):
            return ' '.join([self.game, *(row['Id'] for row in self.containers())])
        else:
            raise AssertionError(text)
        return ''

    def state(self):
        return {'live': self.snapshot(False) if self.payment else None}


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
        word = next((word for word in ['snapshot-', 'backup-payments', 'docker tag', ' up ', 'docker inspect'] if word in text), None)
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
        self.assertEqual(self.server.payment, NEW)
        self.assertEqual((i.LIVE / 'server/chain-gateway/added.ts').read_text(), 'added')
        self.assertEqual(self.server.settings.read_text(), SETTINGS)
        self.assertEqual(i.BACKUP.stat().st_mode & 0o777, 0o700)
        published = (i.ROOT / 'published.json').read_text()
        self.assertEqual(json.loads(published)['acceptedSettings'], {'environment': 'test', 'networks': ['base-sepolia'], 'payoutsOnMainNetworks': False})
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
        for word in ['backup-payments']:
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
        for word in ['docker tag', ' up ']:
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
            for number in range(1, 4):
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
                    # The release writes two sources, the rollback the one that was there before.
                    self.assertEqual(number, 2 if rolling_back else 3)
                    i.shutil.copyfileobj = real
                    if not rolling_back:
                        i.rollback()
                    break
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

    def test_the_rollback_leaves_the_settings_others_changed_since(self):
        i, settings = self.i, self.server.settings
        i.release()
        later = settings.read_text().replace('CHAIN_GATEWAY_GAMES_ENABLED: "true"', 'CHAIN_GATEWAY_GAMES_ENABLED: "false"')
        settings.write_text(later)
        self.assertEqual(i.rollback()['changedByOthers'], ['settings', 'paymentEnvironmentHash'])
        self.assertEqual(settings.read_text(), later)

    def test_the_rollback_never_starts_the_old_program_on_real_money(self):
        i, server = self.i, self.server
        i.release()
        released, live = server.state(), i.LIVE / 'compose.cashier-live.yaml'
        # The cashier runs on real money; its container is gone; its switch was interrupted; or the settings alone say so.
        for change, undo in [(lambda: live.write_text('live'), live.unlink), (lambda: (live.write_text('live'), setattr(server, 'payment', None)), lambda: (live.unlink(), setattr(server, 'payment', NEW))),
                             (lambda: server.write(i.CASHIER_SWITCH, '{}'), i.CASHIER_SWITCH.unlink),
                             (lambda: server.env.update(CHAIN_GATEWAY_MAINNET_PAYOUTS_ENABLED='true'), lambda: server.env.update(CHAIN_GATEWAY_MAINNET_PAYOUTS_ENABLED='false')),
                             (lambda: server.env.update(CHAIN_GATEWAY_TEST_NETWORK_ENABLED='false'), lambda: server.env.update(CHAIN_GATEWAY_TEST_NETWORK_ENABLED='true'))]:
            change()
            calls = len(server.calls)
            with self.assertRaisesRegex(RuntimeError, 'real money|not on the test coins'):
                i.rollback()
            self.assertEqual((len(server.calls), server.images['royal-payments:latest'], i.BACKUP.exists()), (calls, NEW, True))
            undo()
        self.assertEqual(server.state(), released)
        self.assertTrue(i.rollback()['rolledBack'])

    def test_unexpected_settings_or_sources_stop_the_release_before_it_changes_anything(self):
        i, settings = self.i, self.server.settings
        for path, change in [(settings, lambda text: text+'# later\n'), (i.LIVE / 'server/other.ts', lambda text: 'by others')]:
            saved = path.read_text()
            path.write_text(change(saved))
            before = self.server.state()
            with self.assertRaisesRegex(RuntimeError, 'Production changed since review'):
                i.release()
            self.assertEqual((self.server.state(), i.BACKUP.exists()), (before, False))
            path.write_text(saved)

    def test_settings_the_new_program_refuses_stop_the_release_before_it_changes_anything(self):
        i, good = self.i, self.server.said
        for said, message in [(None, 'refuses the settings'), ({**good, 'environment': 'mainnet'}, 'not those of the test network'), ({**good, 'payoutsOpen': True}, 'not those of the test network'),
                              ({**good, 'networks': [{'id': 'base-sepolia'}, {'id': 'base'}]}, 'not those of the test network'),
                              ({**good, 'networks': [{'id': 'base-sepolia', 'payoutError': 'x'}]}, 'refuses the payouts')]:
            self.server.said = said
            with self.assertRaisesRegex(RuntimeError, message):
                i.release()
            self.assertEqual(self.server.state(), self.before)
            self.assertFalse(self.exists('recovery-required.json'))
        self.server.said = good
        self.assertTrue(i.release()['published'], 'the same package can be started again')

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
