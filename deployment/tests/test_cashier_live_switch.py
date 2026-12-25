"""The switch to real money on a make-believe server: only the cashier changes, and any failure puts everything back.
The SQL itself runs on a real database in server-tests/chain-gateway/live-switch.test.ts."""
import importlib.util
import itertools
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import types
import unittest

FOLDER = Path(__file__).resolve().parents[1] / 'cashier-live'
PLAYER = '11111111-1111-4111-8111-111111111111'
NETWORK = {'payout': {'enabled': True}, 'collects': True, 'spareNodes': True}


class Server:
    """Docker, Compose, the database and the disk of the server, as far as switch.py uses them."""

    def __init__(self, root):
        spec = importlib.util.spec_from_file_location('switch', FOLDER / 'switch.py')
        self.s = s = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(s)
        s.LIVE, s.STATE, s.SECRETS = root / 'live', root / 'backups', root / 'secrets'
        s.NEXT, s.ROOT_USER, s.SERVICE_USER = s.SECRETS / 'next', os.getuid(), os.getuid()
        for path in [s.LIVE, s.SECRETS]:
            path.mkdir()
        for name in ['compose.yaml', 'compose.payments.yaml']:
            (s.LIVE / name).write_text(name)
        test = {'game': {'CASH_GAMES_ENABLED': 'true'}, 'payments': {'CHAIN_GATEWAY_ENABLED': 'true', 'CHAIN_GATEWAY_TEST_NETWORK_ENABLED': 'true'}}
        (s.LIVE / s.TEST).write_text(json.dumps({'services': {name: {'environment': row} for name, row in test.items()}, 'secrets': {}}))
        (s.SECRETS / 'cashier-gas-key').write_text('a' * 64)
        self.schemas = {'royal_payments': {'environment': 'test', 'networks': ['base-sepolia']}, 'royal_cash': 'test games'}
        self.wallets, self.active, self.accounts, self.log, self.breaks, self.on_start = 'test balances', 0, 1, [], None, None
        self.judges, self.answer, self.tags, self.spoils = True, None, {'game': 'image-game', 'payments': 'image-payments'}, {}
        self.running = {}
        for service in s.SERVICES:
            self.up(service, [s.LIVE / 'compose.yaml', s.LIVE / 'compose.payments.yaml', s.LIVE / s.TEST])
        self.log.clear()
        s.subprocess = types.SimpleNamespace(run=self.process, CalledProcessError=subprocess.CalledProcessError, SubprocessError=subprocess.SubprocessError)
        seconds = itertools.count(20261225000000)
        s.time = types.SimpleNamespace(strftime=lambda *_: str(next(seconds)), gmtime=lambda: None, monotonic=lambda: 0, sleep=lambda _: None)
        s.signal = types.SimpleNamespace(signal=lambda *_: None, SIG_IGN=None)

    def new_settings(self, networks=('base',), **settings):
        s = self.s
        s.NEXT.mkdir(mode=0o700)
        rows = {'networks.json': json.dumps({'networks': [{'id': name} for name in networks], 'turnkey': {}}), 'gas-key': '1' * 64, 'sender-key': '0x' + '2' * 64,
                'settings.json': json.dumps({'accounts': [PLAYER], 'minDepositUnits': '5000000', 'payoutsOpen': False, **settings}),
                **{name: name for name in ['telegram-token', 'misttrack-key', 'turnkey-key.json']},
                **{f'rpc-{name}-{end}': 'https://node.invalid/secret' for name in networks for end in s.NODES}}
        for name, text in rows.items():
            (s.NEXT / name).write_text(text)
            (s.NEXT / name).chmod(0o400)

    def process(self, args, input=None, check=False, **_):
        try:
            code, out, error = 0, self.answered([str(a) for a in args], input), ''
        except LookupError as failure:
            code, out, error = 1, '', 'ERROR:  ' + str(failure.args[0])
        if check and code:
            raise subprocess.CalledProcessError(code, 'docker', stderr=error)
        return types.SimpleNamespace(returncode=code, stdout=out, stderr=error)

    def answered(self, args, text):
        words = args[1:]
        if words[0] == 'inspect':
            return json.dumps([self.running[next(service for service, name in self.s.SERVICES.items() if name == words[1])]])
        if words[:2] == ['image', 'inspect']:
            return json.dumps([{'Id': self.tags[words[2]]}])
        if words[0] == 'ps':
            return 'royal-caddy-1 same\n'
        if words[0] == 'stop':
            service = next(service for service, name in self.s.SERVICES.items() if name == words[-1])
            self.running[service]['State']['Health']['Status'] = 'stopped'
            self.log.append('stop ' + service)
            return ''
        if words[0] == 'exec':
            if 'grep' in words:
                if not self.judges:
                    raise LookupError('no such word')
                return ''
            return self.database(text)
        files = [Path(words[i + 1]) for i, word in enumerate(words) if word == '-f']
        if 'config' in words:
            return json.dumps(self.config(files))
        if 'run' in words:
            assert 'PGHOST=127.0.0.1' in words and words[-1] == '--check-settings'
            overlay = json.loads(files[-1].read_text())
            networks = json.loads(Path(overlay['secrets']['cashier_live_networks_json']['file']).read_text())['networks']
            return 'noise\n' + json.dumps(self.answer or {'environment': 'mainnet', 'telegram': True, 'sanctions': True, 'ownerWithdrawals': True, 'signer': 'turnkey',
                                                          'networks': [{'id': row['id'], **NETWORK} for row in networks]})
        self.up(words[-1], files)
        return ''

    def config(self, files):
        services = {service: {'image': service, 'environment': {'OWN': service}, 'secrets': []} for service in self.s.SERVICES}
        secrets = {}
        for file in files:
            if file.name in [self.s.TEST, self.s.OVERLAY]:
                row = json.loads(file.read_text())
                for service, part in row['services'].items():
                    services[service]['environment'] |= part['environment'] | self.spoils
                    services[service]['secrets'] += [{'source': name} for name in part.get('secrets', [])]
                secrets |= row['secrets']
        return {'services': services, 'secrets': secrets}

    def up(self, service, files):
        self.log.append('start ' + service)
        if service == 'game':
            self.schemas.setdefault('royal_cash', 'new games')
        env = self.config(files)['services'][service]['environment']
        if service == 'payments':
            held = self.schemas['royal_payments']
            wanted = 'test' if 'CHAIN_GATEWAY_TEST_NETWORK_ENABLED' in env else 'mainnet'
            held['environment'] = held['environment'] or wanted
            assert held['environment'] == wanted, 'test coins and real money in one journal'
        broken = self.breaks == service and self.s.OVERLAY in [f.name for f in files]
        if broken:
            self.breaks = None
        self.running[service] = {'Id': service + str(len(self.log)), 'Image': self.tags[service], 'Mounts': [], 'NetworkSettings': {'Networks': {}},
            'State': {'Health': {'Status': 'healthy'}}, 'Config': {'Env': [k + '=' + v for k, v in {**env, **({'EXTRA': '1'} if broken else {})}.items()], 'User': '1000', 'Cmd': None, 'Entrypoint': None,
                'Labels': {'com.docker.compose.project.config_files': ','.join(map(str, files)), 'com.docker.compose.service': service}},
            'HostConfig': {key: None for key in ['PortBindings', 'Memory', 'NanoCpus', 'CpuShares', 'ReadonlyRootfs', 'CapDrop', 'SecurityOpt', 'RestartPolicy']}}
        if self.on_start:
            self.on_start(service, files)

    def database(self, text):
        found = self.schemas.get('royal_payments')
        if text.startswith('SELECT to_regclass'):
            return 't' if found and found['environment'] else 'f'
        if text.startswith('SELECT json_build_object'):
            return json.dumps(found)
        if text.startswith('SELECT to_regnamespace'):
            return 't' if re.search(r"'(\w+)'", text)[1] in self.schemas else 'f'
        if 'royal_game.accounts' in text:
            return str(self.accounts)
        if text.startswith('SELECT (SELECT count(*) FROM royal_game.combat_matches'):
            return str(self.active)
        assert 'STAMP' not in text and all(row['State']['Health']['Status'] == 'stopped' for row in self.running.values()), 'the services still run'
        stamp = re.search(r'royal_payments_test_(\d{14})', text)[1]
        if 'AUTHORIZATION royal_payments_app' in text:
            for name in ['royal_payments', 'royal_cash']:
                self.schemas[f'{name}_test_{stamp}'] = self.schemas.pop(name)
            self.schemas['royal_payments'], self.wallets = {'environment': None, 'networks': []}, None
        else:
            if found['networks']:
                raise LookupError('A player has an address for real money')
            for name in ['royal_payments', 'royal_cash']:
                if name in self.schemas:
                    self.schemas[f'{name}_unused_{stamp}'] = self.schemas.pop(name)
                self.schemas[name] = self.schemas.pop(f'{name}_test_{stamp}')
            self.wallets = 'test balances'
        return ''

    def state(self):
        """Everything that must be as before after a failure. The schemas a failed switch made may stay, under their own names."""
        s = self.s
        return {'files': {path.name: path.read_text() for path in s.LIVE.iterdir()}, 'next': sorted(p.name for p in s.NEXT.iterdir()), 'wallets': self.wallets,
                'schemas': {name: row for name, row in self.schemas.items() if '_unused_' not in name}, 'secrets': sorted(p.name for p in s.SECRETS.iterdir()),
                'running': {service: sorted(row['Config']['Env']) for service, row in self.running.items()}, 'health': [row['State']['Health']['Status'] for row in self.running.values()]}


class Switch(unittest.TestCase):
    maxDiff = None

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.server = Server(Path(folder.name).resolve())
        self.s = self.server.s

    def refused(self, words, call=None):
        with self.assertRaisesRegex(RuntimeError, words):
            (call or self.s.check)()

    def switched(self):
        self.server.new_settings()
        return self.s.apply(self.s.check()['code'])

    def test_the_test_coins_are_put_aside_and_real_money_begins_with_an_empty_journal(self):
        server, s = self.server, self.s
        server.new_settings()
        before = server.state()
        report = s.check()
        self.assertEqual((server.state(), server.log), (before, []), 'a check changes nothing')
        self.assertEqual(report['restarts'], ['game', 'payments'])
        for hidden in [PLAYER, '1' * 64, 'node.invalid']:
            self.assertNotIn(hidden, json.dumps(report))
        result = s.apply(report['code'])
        self.assertEqual(server.log, ['stop payments', 'stop game', 'start game', 'start payments'])
        old = result['testJournalKeptAs']
        self.assertEqual(server.schemas[old], {'environment': 'test', 'networks': ['base-sepolia']})
        self.assertEqual((server.schemas['royal_payments'], server.schemas['royal_cash'], server.wallets), ({'environment': 'mainnet', 'networks': []}, 'new games', None))
        env = dict(row.split('=', 1) for row in server.running['payments']['Config']['Env'])
        self.assertNotIn('CHAIN_GATEWAY_TEST_NETWORK_ENABLED', env)
        self.assertEqual((env['OWN'], env['CHAIN_GATEWAY_MAINNET_PAYOUTS_ENABLED'], env['CHAIN_GATEWAY_AUTO_APPROVE_ENABLED'], env['CHAIN_GATEWAY_TRIAL_ACCOUNT_IDS']), ('payments', 'false', 'false', PLAYER))
        self.assertEqual(env['CHAIN_GATEWAY_RPC_BASE_SECONDARY_SPARE_FILE'], '/run/secrets/cashier_live_rpc_base_secondary_spare')
        overlay = json.loads((s.LIVE / s.OVERLAY).read_text())
        self.assertTrue(all(Path(row['file']).is_file() for row in overlay['secrets'].values()), 'the secrets are where the services look for them')
        self.assertFalse(s.NEXT.exists())
        self.assertEqual(s.STATE.stat().st_mode & 0o777, 0o700)

    def test_any_failure_puts_the_test_coins_back(self):
        server, s = self.server, self.s
        server.new_settings()
        before = server.state()
        for service in ['game', 'payments']:
            server.breaks = service
            self.refused('Settings differ after the restart: ' + service, lambda: s.apply(s.check()['code']))
            self.assertEqual(server.state(), before)
        real, s.sql = s.sql, lambda text: (_ for _ in ()).throw(RuntimeError('The database refused: busy')) if 'AUTHORIZATION' in text else real(text)
        self.refused('busy', lambda: s.apply(s.check()['code']))
        self.assertEqual(server.state(), before)
        s.sql = real
        self.assertTrue(s.apply(s.check()['code'])['applied'], 'and it can be tried again')

    def test_an_interrupted_run_is_finished_by_a_rollback(self):
        server, s = self.server, self.s
        server.new_settings()
        before, undo = server.state(), s.restore
        for point in ['stop', 'sql', 'start']:
            s.restore = lambda: None  # The power went off: nobody undoes anything.
            name = point if point != 'sql' else 'write'
            real = getattr(s, name)
            calls = []

            def dies(*args):
                calls.append(args)
                if name == 'write' and args[0].name != s.OVERLAY or name == 'write' and args[0].parent != s.LIVE:
                    return real(*args)
                raise KeyboardInterrupt
            code = s.check()['code']
            setattr(s, name, dies)
            with self.assertRaises(KeyboardInterrupt):
                s.apply(code)
            setattr(s, name, real)
            s.restore = undo
            self.assertTrue(calls)
            self.refused('rollback first')
            self.assertEqual(s.rollback(), {'rolledBack': True})
            self.assertEqual(server.state(), before, point)

    def test_a_rollback_is_refused_once_a_player_has_an_address(self):
        server, s = self.server, self.s
        server.new_settings()
        before = server.state()
        s.apply(s.check()['code'])
        server.schemas['royal_payments']['networks'] = ['base']
        self.refused('Players have addresses for real money', s.rollback)
        server.schemas['royal_payments']['networks'] = []
        extra = s.LIVE / 'compose.other.yaml'
        extra.write_text('of another release')
        server.up('game', [*s.files_of(server.running['game']), extra])
        s.rollback()
        self.assertEqual(server.state(), {**before, 'files': {**before['files'], extra.name: 'of another release'}})
        self.assertIn(extra, s.files_of(server.running['game']))
        self.refused('not applied', s.rollback)

    def test_an_address_given_before_the_failure_keeps_the_new_cashier(self):
        server, s = self.server, self.s
        server.new_settings()

        def given(service, files):
            if service == 'payments':
                server.schemas['royal_payments']['networks'] = ['base']
        server.breaks, server.on_start = 'payments', given
        self.refused('the new cashier stays on', lambda: s.apply(s.check()['code']))
        self.assertEqual(server.schemas['royal_payments']['environment'], 'mainnet')
        self.assertEqual([row['State']['Health']['Status'] for row in server.running.values()], ['healthy', 'healthy'])
        server.new_settings()
        self.assertEqual(s.check()['restarts'], ['payments'], 'it is repaired with new settings')

    def test_new_settings_later_restart_the_payment_service_alone_and_a_failure_returns_the_old_ones(self):
        server, s = self.server, self.s
        self.switched()
        server.schemas['royal_payments']['networks'] = ['base']
        journal, first = dict(server.schemas['royal_payments']), (s.LIVE / s.OVERLAY).read_text()
        server.log.clear()
        server.new_settings(networks=['tron'])
        self.refused('Players have addresses in a network that is not in the new settings: base')
        for path in s.NEXT.iterdir():
            path.unlink()
        s.NEXT.rmdir()
        server.new_settings(networks=['base', 'tron'], accounts='all', payoutsOpen=True)
        server.active, server.breaks = 3, 'payments'
        report = s.check()
        self.assertEqual((report['restarts'], report['activeMatches']), (['payments'], None))
        self.refused('Settings differ after the restart', lambda: s.apply(report['code']))
        self.assertEqual((s.LIVE / s.OVERLAY).read_text(), first)
        s.apply(s.check()['code'])
        env = dict(row.split('=', 1) for row in server.running['payments']['Config']['Env'])
        self.assertEqual((env['CHAIN_GATEWAY_MAINNET_PAYOUTS_ENABLED'], 'CHAIN_GATEWAY_TRIAL_ACCOUNT_IDS' in env, 'CHAIN_GATEWAY_RPC_TRON_PRIMARY_FILE' in env), ('true', False, True))
        self.assertEqual({row.split()[1] for row in server.log}, {'payments'}, 'the game goes on')
        self.assertEqual(server.schemas['royal_payments'], journal)
        self.refused('Settings were changed since the switch', s.rollback)

    def test_the_code_belongs_to_what_was_shown(self):
        server, s = self.server, self.s
        server.new_settings()
        code = s.check()['code']
        file = s.NEXT / 'settings.json'
        file.chmod(0o600)
        file.write_text(file.read_text().replace('false', 'true'))
        file.chmod(0o400)
        self.refused('check again', lambda: s.apply(code))
        server.active = 1
        self.refused('Paid matches are active', lambda: s.apply(s.check()['code']))
        self.assertEqual(server.log, [])

    def test_wrong_files_settings_and_keys_are_refused(self):
        server, s = self.server, self.s
        self.refused('No new settings')
        server.new_settings()

        def changed(name, text, words, mode=0o400):
            path = s.NEXT / name
            old = path.read_text() if path.exists() else None
            if old is not None:
                path.unlink()
            if text is not None:
                path.write_text(text)
                path.chmod(mode)
            self.refused(words)
            path.unlink(missing_ok=True)
            if old is not None:
                path.write_text(old)
                path.chmod(0o400)
        chosen = json.loads((s.NEXT / 'settings.json').read_text())
        changed('rpc-base-primary-spare', None, 'Missing: rpc-base-primary-spare')
        changed('cashier-payout-key', '3' * 64, 'Not needed: cashier-payout-key')
        changed('gas-key', '3' * 64, 'Wrong owner, permissions or size: gas-key', 0o440)
        changed('misttrack-key', '', 'Wrong owner, permissions or size: misttrack-key')
        changed('gas-key', '0x' + 'A' * 64, 'A key of the test coins')
        changed('gas-key', '2' * 64, 'two different keys')
        for wrong in [{'accounts': []}, {'accounts': ['x']}, {'accounts': [PLAYER, PLAYER]}, {'minDepositUnits': 0}, {'payoutsOpen': 'yes'}, {'more': 1}]:
            changed('settings.json', json.dumps({**chosen, **wrong}), 'settings.json: ')
        server.accounts = 0
        self.refused('An account does not exist')
        server.accounts = 1
        s.NEXT.chmod(0o755)
        self.refused('must be closed')
        s.NEXT.chmod(0o700)
        self.assertTrue(s.check()['code'])

    def test_what_the_payment_service_would_refuse_and_a_changed_server_stop_it(self):
        server, s = self.server, self.s
        server.new_settings()
        good = {'environment': 'mainnet', 'telegram': True, 'sanctions': True, 'ownerWithdrawals': True, 'signer': 'turnkey', 'networks': [{'id': 'base', **NETWORK}]}
        for answer, words in [({'error': 'Invalid sweep'}, 'would not start: Invalid sweep'), ({**good, 'environment': 'test'}, 'not settings for real money'),
                              ({**good, 'telegram': False}, 'Notices'), ({**good, 'networks': [{'id': 'base', **NETWORK, 'spareNodes': False}]}, 'missing in: base'),
                              ({**good, 'networks': [{'id': 'base', **NETWORK, 'payoutError': 'no'}]}, 'missing in: base')]:
            server.answer = answer
            self.refused(words)
        server.answer, server.judges = None, False
        self.refused('Install the payment service')
        server.judges, server.tags['payments'] = True, 'another program'
        self.refused('Image tag moved: payments')
        server.tags['payments'] = 'image-payments'
        server.running['game']['Config']['Env'][0] = 'OWN=changed by hand'
        self.refused('Running settings differ from the files: game')
        server.running['game']['Config']['Env'][0] = 'OWN=game'
        server.spoils = {'OWN': 'another'}
        self.refused('Another file already has settings')
        server.spoils = {}
        server.schemas['royal_payments']['environment'] = 'mainnet'
        self.refused('disagree about the money')


if __name__ == '__main__':
    unittest.main()
