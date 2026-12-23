"""The switch of the cashier on a make-believe server: only its own settings change, and any failure puts everything back."""
import importlib.util
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import tempfile
import types
import unittest

FOLDER = Path(__file__).resolve().parent
IDS = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222']
CASHIER = {'game': {'CASH_GAMES_ENABLED': 'true'}, 'payments': {'CHAIN_GATEWAY_ENABLED': 'true', 'CHAIN_GATEWAY_TRIAL_ACCOUNT_IDS': ','.join(IDS)}}


class Server:
    """Docker, Compose and the disk of the server, as far as configure.py uses them."""

    def __init__(self, root):
        spec = importlib.util.spec_from_file_location('configure', FOLDER / 'configure.py')
        self.c = c = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(c)
        c.ROOT, c.LIVE, c.BACKUP, c.SECRETS = root / 'kit', root / 'live', root / 'backups' / c.NAME, root / 'secrets'
        c.OPERATIONS = root / 'operations.py'
        for path in [c.ROOT, c.LIVE, c.BACKUP.parent, c.SECRETS]:
            path.mkdir()
        c.OPERATIONS.write_text('old backup')
        (c.ROOT / 'operations.py').write_text('new backup')
        (c.ROOT / c.COMPOSE).write_text('cashier')
        (c.ROOT / 'install-manifest.json').write_text(json.dumps({'operationsBefore': c.digest(c.OPERATIONS),
            'files': {name: c.digest(c.ROOT / name) for name in ['operations.py', c.COMPOSE]}}))
        (c.LIVE / '.env').write_text('OWN=1\n')
        for name in ['compose.yaml', 'compose.payments.yaml']:
            (c.LIVE / name).write_text(name)
        for index, name in enumerate(sorted(c.KEYS)):
            (c.SECRETS / name).write_text(str(index + 1) * 64)
        (c.SECRETS / 'cashier-networks.json').write_text(json.dumps({'networks': [{'id': 'base-sepolia', 'chainId': 84532}]}))
        (c.SECRETS / 'cashier-telegram-token').write_text('token')
        for path in c.SECRETS.iterdir():
            path.chmod(0o400)
        self.base = {'game': {'OWN': 'game'}, 'payments': {'OWN': 'payments'}}
        self.extra, self.cash_games, self.breaks, self.active, self.started = {}, CASHIER, None, 0, []
        self.tags, self.others, self.ignored = {service: 'image-' + service for service in c.SERVICES}, 'same', set()
        self.running = {service: self.container(service, [c.LIVE / 'compose.yaml', c.LIVE / 'compose.payments.yaml']) for service in c.SERVICES}
        c.rendered, c.inspect, c.recreate, c.persistent = self.rendered, self.inspect, self.recreate, lambda: {'royal-caddy-1': self.others}
        c.run = self.run
        c.subprocess = types.SimpleNamespace(run=lambda *args, **kwargs: types.SimpleNamespace(returncode=0),
                                             CalledProcessError=subprocess.CalledProcessError, SubprocessError=subprocess.SubprocessError)
        c.signal = types.SimpleNamespace(signal=lambda number, action: self.ignored.add(number) if action == signal.SIG_IGN else None, SIG_IGN=signal.SIG_IGN)
        c.os = types.SimpleNamespace(**{name: getattr(os, name) for name in ['open', 'fdopen', 'chmod', 'replace', 'O_WRONLY', 'O_CREAT', 'O_EXCL']}, chown=lambda *_: None)

    def run(self, args, **_):
        if args[:3] == ['docker', 'image', 'inspect']:
            return json.dumps([{'Id': self.tags[args[3]]}])
        if 'royal-game-1' not in [self.c.SERVICES[service] for service in self.running]:
            raise subprocess.CalledProcessError(1, 'docker exec')
        return json.dumps({'active': self.active, 'accounts': len(IDS), 'cash': False})

    def settings(self, service, files):
        on = any(Path(name).name == self.c.COMPOSE for name in files)
        return {**self.base[service], **(self.cash_games[service] if on else {}), **(self.extra.get(service, {}) if on else {})}

    def rendered(self, files, envfile):
        on = any(Path(name).name == self.c.COMPOSE for name in files)
        return {'services': {service: {'environment': self.settings(service, files), 'image': service,
                                       'secrets': [{'source': 'cashier_gas_key'}] if on and service == 'payments' else []} for service in self.base},
                'secrets': {'cashier_gas_key': {}} if on else {}}

    def container(self, service, files):
        return {'Id': service, 'Image': self.tags[service], 'Mounts': [], 'NetworkSettings': {'Networks': {}}, 'State': {'Running': True, 'Health': {'Status': 'healthy'}},
                'Config': {'Env': [key + '=' + value for key, value in self.settings(service, files).items()], 'User': '1000', 'Cmd': None, 'Entrypoint': None,
                           'Labels': {'com.docker.compose.project.config_files': ','.join(map(str, files))}},
                'HostConfig': {key: None for key in ['PortBindings', 'Memory', 'NanoCpus', 'CpuShares', 'ReadonlyRootfs', 'CapDrop', 'SecurityOpt', 'RestartPolicy']}}

    def inspect(self, name):
        service = next(service for service, container in self.c.SERVICES.items() if container == name)
        if service not in self.running:
            raise subprocess.CalledProcessError(1, 'docker inspect')
        return self.running[service]

    def recreate(self, service, files):
        self.started.append(service)
        on = any(Path(name).name == self.c.COMPOSE for name in files)
        if on and self.breaks == service:
            # Compose has already taken the old container away.
            del self.running[service]
            raise RuntimeError('Service did not become healthy: ' + service)
        self.running[service] = self.container(service, files)

    def state(self):
        c = self.c
        return {'env': (c.LIVE / '.env').read_text(), 'operations': c.OPERATIONS.read_text(), 'compose': (c.LIVE / c.COMPOSE).exists(),
                'running': {service: self.running[service]['Config']['Env'] for service in self.base}, 'kept': c.BACKUP.exists()}


class Switch(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.server = Server(Path(folder.name))
        self.c = self.server.c
        # The files of the test belong to whoever runs it; the owner of the real ones is checked by its own test.
        self.checked, self.c.secrets = self.c.secrets, lambda: None

    def test_apply_adds_only_the_cashier_and_starts_the_game_first(self):
        before = self.server.state()
        self.assertEqual(self.c.switch('check', IDS)['added'], {service: sorted(row) for service, row in CASHIER.items()})
        self.assertEqual(self.server.state(), before, 'a check changes nothing')
        result = self.c.switch('apply', IDS)
        self.assertTrue(result['applied'])
        self.assertNotIn(IDS[0], json.dumps(result), 'accounts are counted, not printed')
        after = self.server.state()
        self.assertEqual(self.server.started, ['game', 'payments'])
        self.assertEqual(after['env'], 'OWN=1\n' + self.c.ACCOUNTS + '=' + ','.join(IDS) + '\n')
        self.assertEqual((after['operations'], after['compose'], result['otherServicesChanged']), ('new backup', True, []))
        with self.assertRaisesRegex(RuntimeError, 'already applied'):
            self.c.switch('apply', IDS)

    def test_a_failed_start_puts_everything_back(self):
        for service in ['game', 'payments']:
            before = self.server.state()
            self.server.breaks = service
            with self.assertRaisesRegex(RuntimeError, 'did not become healthy'):
                self.c.switch('apply', IDS)
            # The new backup program stays: it reads the old database as well, and the old one would skip the money of the games.
            self.assertEqual(self.server.state(), {**before, 'operations': 'new backup'})
            self.assertEqual(self.server.ignored, set(self.c.SIGNALS), 'a dropped connection cannot stop the restore')
        self.server.breaks = None
        self.assertTrue(self.c.switch('apply', IDS)['applied'], 'and it can be tried again')

    def test_a_foreign_setting_an_active_match_or_another_backup_program_stops_it(self):
        before = self.server.state()
        self.server.extra = {'payments': {'NOWPAYMENTS_ENABLED': 'true'}}
        with self.assertRaisesRegex(RuntimeError, 'Other settings would change'):
            self.c.switch('apply', IDS)
        self.server.extra, self.server.active = {}, 1
        with self.assertRaisesRegex(RuntimeError, 'Paid matches are active'):
            self.c.switch('apply', IDS)
        self.server.active = 0
        self.server.running['game']['Config']['Env'].append('OWN=changed by hand')
        with self.assertRaisesRegex(RuntimeError, 'Running settings differ'):
            self.c.switch('apply', IDS)
        self.server.running['game']['Config']['Env'].pop()
        self.server.tags['payments'] = 'another program'
        with self.assertRaisesRegex(RuntimeError, 'Image tag moved: payments'):
            self.c.switch('apply', IDS)
        self.server.tags['payments'] = 'image-payments'
        self.assertEqual(self.server.state(), before)
        self.assertEqual(self.server.started, [])
        self.c.OPERATIONS.write_text('someone else')
        with self.assertRaisesRegex(RuntimeError, 'Another backup program'):
            self.c.switch('apply', IDS)

    def test_rollback_keeps_what_others_changed_since(self):
        before = self.server.state()
        self.c.switch('apply', IDS)
        with (self.c.LIVE / '.env').open('a') as output:
            output.write('NEW=2\n')
        self.server.started.clear()
        self.c.OPERATIONS.write_text('a later version of someone else')
        self.assertEqual(self.c.rollback(), {'rolledBack': True, 'databaseChanged': False, 'backupProgramKept': True})
        self.assertEqual(self.server.state(), {**before, 'env': 'OWN=1\nNEW=2\n', 'operations': 'a later version of someone else'})
        self.assertEqual(self.server.started, ['payments', 'game'])
        with self.assertRaisesRegex(RuntimeError, 'not applied'):
            self.c.rollback()

    def test_an_interrupted_switch_can_always_be_rolled_back(self):
        # Killed after every single step, without a chance to clean up: the rollback finishes the job and the switch can be tried again.
        before, steps = self.server.state(), []
        real = {'copy2': shutil.copy2, **{name: getattr(self.c, name) for name in ['swap', 'recreate', 'restore', 'put_away', 'shutil']}}

        class Killed(BaseException):
            pass

        def step(name, left):
            def act(*args, **kwargs):
                real[name](*args, **kwargs)
                steps.append(name)
                if len(steps) == left:
                    raise Killed()
            return act
        for left in range(1, 10):
            steps.clear()
            self.c.swap, self.c.recreate, self.c.shutil = step('swap', left), step('recreate', left), types.SimpleNamespace(copy2=step('copy2', left))
            self.c.restore = self.c.put_away = lambda *_: None
            with self.assertRaises(Killed):
                self.c.switch('apply', IDS)
            for name in ['swap', 'recreate', 'restore', 'put_away', 'shutil']:
                setattr(self.c, name, real[name])
            self.assertTrue(self.c.BACKUP.exists())
            with self.assertRaisesRegex(RuntimeError, 'was interrupted'):
                self.c.switch('apply', IDS)
            self.c.rollback()
            self.assertEqual({**self.server.state(), 'operations': None}, {**before, 'operations': None}, left)
            self.assertEqual([path.name for folder in [self.c.LIVE, self.c.OPERATIONS.parent] for path in folder.iterdir() if path.name.startswith('.')], ['.env'], left)
        self.assertEqual(steps, ['copy2', 'copy2', 'copy2', 'swap', 'copy2', 'swap', 'swap', 'recreate', 'recreate'], 'every step was tried')
        self.assertTrue(self.c.switch('apply', IDS)['applied'])

    def test_a_dropped_connection_ends_in_the_restore(self):
        source = (FOLDER / 'configure.py').read_text()
        head, tail = source.split('def main(args):')
        body = 'def main(args):\n    print("ready", flush=True)\n    try:\n        time.sleep(30)\n    except BaseException as error:\n        print("restoring", error, flush=True)\n        raise\n'
        script = self.c.LIVE.parent / 'waiting.py'
        script.write_text(head + body + tail[tail.index('\n\n\n'):])
        for number in self.c.SIGNALS:
            process = subprocess.Popen([sys.executable, str(script)], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
            self.assertEqual(process.stdout.readline(), 'ready\n')
            process.send_signal(number)
            self.assertIn('restoring Interrupted by signal', process.communicate(timeout=10)[0])

    def test_a_full_disk_before_the_first_change_restarts_nothing(self):
        before, copy = self.server.state(), self.c.shutil.copy2

        def full(*_):
            raise OSError('No space left on device')
        self.c.shutil = types.SimpleNamespace(copy2=full)
        with self.assertRaisesRegex(OSError, 'No space'):
            self.c.switch('apply', IDS)
        self.assertEqual((self.server.state(), self.server.started), (before, []))
        self.c.shutil = types.SimpleNamespace(copy2=copy)
        self.assertTrue(self.c.switch('apply', IDS)['applied'])

    def test_the_very_bytes_of_the_settings_come_back(self):
        (self.c.LIVE / '.env').write_bytes(b'OWN=1\r\n\r\nLAST=2')
        self.c.switch('apply', IDS)
        self.c.rollback()
        self.assertEqual((self.c.LIVE / '.env').read_bytes(), b'OWN=1\r\n\r\nLAST=2')

    def test_a_neighbour_that_restarts_meanwhile_is_reported_and_undoes_nothing(self):
        real = self.c.recreate

        def recreate(*args):
            real(*args)
            self.server.others = 'new'
        self.c.recreate = recreate
        result = self.c.switch('apply', IDS)
        self.assertEqual((result['applied'], result['otherServicesChanged']), (True, ['royal-caddy-1']))
        self.assertTrue(self.server.state()['compose'])

    def test_rollback_waits_for_paid_matches_unless_told_otherwise(self):
        self.c.switch('apply', IDS)
        self.server.active = 1
        with self.assertRaisesRegex(RuntimeError, 'Paid matches are active'):
            self.c.rollback()
        del self.server.running['game']
        with self.assertRaisesRegex(RuntimeError, 'does not answer'):
            self.c.rollback()
        self.assertTrue((self.c.LIVE / self.c.COMPOSE).exists())
        self.c.rollback(now=True)
        self.assertEqual(self.server.running['game']['Config']['Env'], ['OWN=game'])

    def test_rollback_does_not_start_another_program(self):
        self.c.switch('apply', IDS)
        self.server.tags['game'] = 'a release that was not finished'
        with self.assertRaisesRegex(RuntimeError, 'Image tag moved: game'):
            self.c.rollback()
        self.assertTrue(self.server.state()['compose'])

    def test_one_service_that_does_not_come_back_leaves_the_rollback_repeatable(self):
        self.c.switch('apply', IDS)
        real, self.c.recreate = self.c.recreate, lambda service, files: self.fail_payments(service, files, real)
        with self.assertRaisesRegex(RuntimeError, 'repeat the rollback: payments'):
            self.c.rollback()
        self.assertEqual(self.server.running['game']['Config']['Env'], ['OWN=game'], 'the game is back all the same')
        self.c.recreate = real
        self.assertTrue(self.c.rollback()['rolledBack'])

    def fail_payments(self, service, files, real):
        if service == 'payments':
            raise RuntimeError('Service did not become healthy: payments')
        real(service, files)

    def test_keys_are_closed_separate_and_only_for_the_test_network(self):
        path, me = self.c.SECRETS, os.getuid()
        source = (FOLDER / 'configure.py').read_text()
        self.assertIn('info.st_uid == 1000', source)

        def check(owner=1000):
            # The same check with this user in place of the user of the service.
            space = dict(vars(self.c))
            exec(source[source.index('def secrets():'):source.index('def swap(')].replace('st_uid == 1000', 'st_uid == ' + str(me if owner == 1000 else owner)), space)
            space['secrets']()
        check()
        with self.assertRaisesRegex(RuntimeError, 'Wrong owner'):
            check(owner=me + 1)
        (path / 'cashier-gas-key').chmod(0o440)
        with self.assertRaisesRegex(RuntimeError, 'Wrong owner or permissions: cashier-gas-key'):
            check()
        (path / 'cashier-gas-key').chmod(0o600)
        (path / 'cashier-gas-key').write_text('0x' + (path / 'cashier-payout-key').read_text())
        (path / 'cashier-gas-key').chmod(0o400)
        with self.assertRaisesRegex(RuntimeError, 'a key of its own'):
            check()
        (path / 'cashier-gas-key').unlink()
        with self.assertRaisesRegex(RuntimeError, 'Missing secret file'):
            check()

    def test_arguments(self):
        for args in [[], ['apply'], ['apply', 'someone'], ['apply', IDS[0] + ',' + IDS[0]], ['rollback', IDS[0]], ['rollback', 'now', 'x'], ['release']]:
            with self.assertRaises(RuntimeError):
                self.c.main(args)


if __name__ == '__main__':
    unittest.main()
