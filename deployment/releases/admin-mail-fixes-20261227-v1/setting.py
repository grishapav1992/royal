"""Pass ROYAL_ADMIN_KEYS (empty: letters only) to the game server after `deploy.py release`. `undo` restores the file; run it before `deploy.py rollback`.

The compose file of the server differs from the repository, so one line is added and the resolved configuration is compared.
"""
import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess
import sys

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parent
LIVE = Path('/opt/royal')
FILE = LIVE / 'compose.yaml'
KEEP = Path('/opt/royal-backups') / ROOT.name / 'config' / 'compose.yaml'
ANCHOR = '      FINANCE_ADMIN_ACCOUNT_IDS: ${FINANCE_ADMIN_ACCOUNT_IDS:-}\n'
LINE = '      ROYAL_ADMIN_KEYS: ${ROYAL_ADMIN_KEYS:-}\n'


def require(value, message):
    if not value:
        raise RuntimeError(message)


def load(name, file):
    spec = importlib.util.spec_from_file_location(name, ROOT / file)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def output(args):
    return subprocess.run(args, cwd=LIVE, check=True, capture_output=True, text=True).stdout


def running():
    row = json.loads(output(['docker', 'inspect', 'royal-game-1']))[0]
    environment = dict(item.split('=', 1) for item in row['Config']['Env'])
    return {'image': row['Image'], 'files': row['Config']['Labels']['com.docker.compose.project.config_files'].split(','),
            'environment': environment, 'mounts': sorted((m['Source'], m['Destination'], m['RW']) for m in row['Mounts'])}


def main():
    operation = sys.argv[1:]
    require(ROOT.parent == Path('/opt/royal-releases') and operation in [['apply'], ['undo']], 'Unexpected path or operation')
    manifest = json.loads((ROOT / 'install-manifest.json').read_text())
    for name, digest in manifest['support'].items():
        require(hashlib.sha256((ROOT / name).read_bytes()).hexdigest() == digest, 'Support file changed: ' + name)
    require(json.loads((ROOT / 'published.json').read_text())['published'], 'Install the server first')
    sys.path.insert(0, str(ROOT))
    production = load('setting_production_guard', 'production-guard.py')
    production.ROOT, production.NAME = ROOT, ROOT.name
    base = production.configure()
    with production.publication_locks():
        before, text = running(), FILE.read_text()
        require(not FILE.is_symlink() and str(FILE) in before['files'], 'Unexpected compose file')
        config = lambda: json.loads(output(['docker', 'compose', *[v for f in before['files'] for v in ['-f', f]], 'config', '--format', 'json']))
        old = config()
        if operation == ['apply']:
            require(text.count(ANCHOR) == 1 and 'ROYAL_ADMIN_KEYS' not in text and 'ROYAL_ADMIN_KEYS' not in before['environment'], 'The setting is already there')
            wanted = text.replace(ANCHOR, ANCHOR + LINE)
            KEEP.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            with KEEP.open('x') as copy:
                copy.write(text)
        else:
            wanted = KEEP.read_text()
            require(text == wanted.replace(ANCHOR, ANCHOR + LINE), 'The compose file changed since')

        def put(value):
            draft = FILE.with_name('.compose.yaml.setting')
            draft.write_text(value)
            draft.chmod(FILE.stat().st_mode & 0o777)
            draft.replace(FILE)

        gate = base.quiet_gate()
        try:
            gate.confirm()
            put(wanted)
            try:
                new = config()
                for value in [old, new]:
                    value['services']['game']['environment'].pop('ROYAL_ADMIN_KEYS', None)
                require(old == new, 'Something else in the configuration would change')
            except BaseException:
                put(text)
                raise
            base.compose(gate)
            gate.release()
        finally:
            gate.close()
        base.healthy()
        after = running()
        value = after['environment'].pop('ROYAL_ADMIN_KEYS', None)
        before['environment'].pop('ROYAL_ADMIN_KEYS', None)
        require(value == ('' if operation == ['apply'] else None) and after == before, 'The container differs in more than the setting')
        print(json.dumps({'operation': operation[0], 'healthy': True, 'keys': value, 'image': after['image'],
                          'composeSha256': hashlib.sha256(FILE.read_bytes()).hexdigest()}))


if __name__ == '__main__':
    main()
