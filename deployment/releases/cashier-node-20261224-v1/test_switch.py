"""The switch on a copy of the two files with a pretended Docker: applied, undone after a failure, rolled back."""
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('cashier_node_switch', Path(__file__).with_name('switch.py'))
switch = importlib.util.module_from_spec(spec)
spec.loader.exec_module(switch)
OLD, NEW = switch.NODES


class SwitchTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        root = Path(folder.name).resolve()
        live = root / 'royal'
        live.mkdir()
        self.compose, self.networks = live / 'compose.cashier-test.yaml', root / 'cashier-networks.json'
        self.compose.write_text('services:\n  payments:\n    environment:\n      ' + switch.KEY + ': ' + OLD + '\n      OTHER: kept\n')
        self.networks.write_text('{"networks": [{"id": "base-sepolia", "maxBlockRange": 200, "chatId": "555000111"}]}')
        self.networks.chmod(0o400)
        self.before = {path: path.read_text() for path in (self.compose, self.networks)}
        values = {'LIVE': live, 'BACKUP': root / switch.NAME, 'CHANGES': dict(zip((self.compose, self.networks), switch.CHANGES.values()))}
        for name, value in values.items():
            self.addCleanup(setattr, switch, name, getattr(switch, name))
            setattr(switch, name, value)
        self.addCleanup(setattr, switch, 'run', switch.run)
        switch.run, self.restarts, self.extra, self.image = self.run_command, 0, {}, 'sha256:one'
        self.env = self.settings()

    def settings(self):
        return {switch.KEY: self.compose.read_text().split(switch.KEY + ': ')[1].split('\n')[0], 'OTHER': 'kept'}

    def run_command(self, args):
        if args[:3] == ['docker', 'image', 'inspect']:
            return json.dumps([{'Id': self.image}])
        if args[:2] == ['docker', 'inspect']:
            host = dict.fromkeys(['Memory', 'NanoCpus', 'CapDrop', 'SecurityOpt', 'ReadonlyRootfs', 'RestartPolicy', 'PortBindings'])
            return json.dumps([{'Image': 'sha256:one', 'Mounts': [], 'HostConfig': host, 'NetworkSettings': {'Networks': {}}, 'State': {'Health': {'Status': 'healthy'}},
                                'Config': {'Env': [k + '=' + v for k, v in self.env.items()], 'User': '', 'Cmd': None, 'Entrypoint': None,
                                           'Labels': {'com.docker.compose.project.config_files': str(self.compose)}}}])
        if 'config' in args:
            return json.dumps({'services': {'payments': {'image': 'royal-payments:latest', 'environment': self.settings()}}})
        self.assertEqual(args[-1], 'payments')
        self.restarts += 1
        self.env = {**self.settings(), **self.extra}
        return ''

    def test_apply_and_rollback(self):
        self.assertTrue(switch.switch('check')['ready'])
        self.assertEqual((self.restarts, self.settings()[switch.KEY]), (0, OLD))
        self.assertTrue(switch.switch('apply')['applied'])
        self.assertEqual((self.restarts, self.env[switch.KEY]), (1, NEW))
        self.assertEqual(self.networks.read_text(), self.before[self.networks].replace('200', '2000'))
        self.assertEqual(self.networks.stat().st_mode & 0o777, 0o400)
        with self.assertRaisesRegex(RuntimeError, 'already applied'):
            switch.switch('apply')
        self.assertTrue(switch.switch('rollback')['rolledBack'])
        self.assertEqual({path: path.read_text() for path in self.before}, self.before)
        self.assertEqual((self.restarts, self.env[switch.KEY]), (2, OLD))

    def test_a_restart_that_changes_more_is_undone(self):
        self.extra = {'SURPRISE': '1'}
        with self.assertRaisesRegex(RuntimeError, 'Other settings changed'):
            switch.switch('apply')
        self.assertEqual({path: path.read_text() for path in self.before}, self.before)
        self.assertEqual(self.restarts, 2)
        self.assertFalse(switch.BACKUP.exists())

    def test_unexpected_files_or_program_stop_before_any_change(self):
        self.image = 'sha256:two'
        with self.assertRaisesRegex(RuntimeError, 'Image tag moved'):
            switch.switch('apply')
        self.image = 'sha256:one'
        self.networks.chmod(0o600)
        self.networks.write_text('{}')
        with self.assertRaisesRegex(RuntimeError, 'Unexpected settings'):
            switch.switch('apply')
        self.assertEqual((self.restarts, self.compose.read_text()), (0, self.before[self.compose]))


if __name__ == '__main__':
    unittest.main()
