"""Another public node and wider searches for the cashier on test coins. Only the payment service restarts; no program and no database changes.

Usage: switch.py check|apply|rollback
Two values change: the primary node of Base Sepolia and maxBlockRange. The settings file is compared and never printed.
"""
from contextlib import ExitStack
from pathlib import Path
import fcntl
import json
import os
import shutil
import signal
import subprocess
import sys
import time

NAME = 'cashier-node-20261224-v1'
LIVE = Path('/opt/royal')
BACKUP = Path('/opt/royal-backups') / NAME
SERVICE, CONTAINER = 'payments', 'royal-payments-1'
KEY = 'CHAIN_GATEWAY_RPC_BASE_SEPOLIA_PRIMARY'
NODES = ('https://sepolia.base.org', 'https://base-sepolia-rpc.publicnode.com')
CHANGES = {LIVE / 'compose.cashier-test.yaml': tuple('      ' + KEY + ': ' + node + '\n' for node in NODES),
           Path('/opt/royal-payment-secrets/cashier-networks.json'): ('"maxBlockRange": 200,', '"maxBlockRange": 2000,')}
LOCKS = ['/opt/royal-releases/themed-publish.lock', '/opt/royal/.client-presentation-deploy.lock', '/opt/royal-game-modules-state/module.lock']


def require(value, message):
    if not value:
        raise RuntimeError(message)


def run(args):
    return subprocess.run(args, check=True, text=True, capture_output=True, cwd=LIVE, timeout=300).stdout


def inspect():
    return json.loads(run(['docker', 'inspect', CONTAINER]))[0]


def environment(row):
    return dict(item.split('=', 1) for item in row['Config']['Env'])


def shape(row):
    """What must stay: the image, the mounts, the networks and the limits."""
    host = row['HostConfig']
    return [row['Image'], sorted(row['NetworkSettings']['Networks']), row['Config']['User'], row['Config']['Cmd'], row['Config']['Entrypoint'],
            sorted((m['Type'], m['Source'], m['Destination'], m['RW']) for m in row['Mounts']), host['Memory'], host['NanoCpus'], host['CapDrop'],
            host['SecurityOpt'], host['ReadonlyRootfs'], host['RestartPolicy'], host['PortBindings']]


def command(row):
    names = row['Config']['Labels']['com.docker.compose.project.config_files'].split(',')
    require(all(Path(name).parent == LIVE and Path(name).name.startswith('compose') for name in names), 'Unexpected Compose files')
    return ['docker', 'compose', '--env-file', str(LIVE / '.env'), *(part for name in names for part in ('-f', name))]


def planned(compose, row):
    """The settings the files give now; the tag must name the program that runs, for a restart takes it from there."""
    service = json.loads(run([*compose, 'config', '--format', 'json']))['services'][SERVICE]
    require(json.loads(run(['docker', 'image', 'inspect', service['image']]))[0]['Id'] == row['Image'], 'Image tag moved')
    values = {key: str(value) for key, value in service['environment'].items() if value is not None}
    require(all(environment(row).get(key) == value for key, value in values.items()), 'Running settings differ from the files')


def write(path, data):
    """In one step, with the owner and permissions of the file it replaces."""
    info, copy = path.stat(), path.with_name('.' + NAME)
    copy.unlink(missing_ok=True)
    with os.fdopen(os.open(copy, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'wb') as output:
        output.write(data)
    os.chown(copy, info.st_uid, info.st_gid)
    os.chmod(copy, info.st_mode & 0o777)
    os.replace(copy, path)


def recreate(compose):
    run([*compose, 'up', '-d', '--no-deps', '--no-build', '--pull', 'never', '--force-recreate', SERVICE])
    deadline = time.monotonic() + 180
    while time.monotonic() < deadline:
        if inspect()['State'].get('Health', {}).get('Status') == 'healthy':
            return
        time.sleep(1)
    raise RuntimeError('The payment service did not become healthy')


def restore(compose):
    for number in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        signal.signal(number, signal.SIG_IGN)
    for path in CHANGES:
        write(path, (BACKUP / path.name).read_bytes())
    recreate(compose)
    BACKUP.rename(BACKUP.with_name(NAME + '-undone-' + str(time.time_ns())))


def switch(mode):
    before = inspect()
    compose = command(before)
    if mode == 'rollback':
        require(BACKUP.is_dir(), 'The switch is not applied')
        for path, (old, new) in CHANGES.items():
            require(path.read_text() == (BACKUP / path.name).read_text().replace(old, new), 'Others changed the file since: ' + path.name)
        restore(compose)
        return {'rolledBack': True}
    require(before['State']['Health']['Status'] == 'healthy' and not BACKUP.exists(), 'Not healthy or already applied')
    planned(compose, before)
    texts = {}
    for path, (old, new) in CHANGES.items():
        require(path.is_file() and not path.is_symlink(), 'Unsafe file: ' + path.name)
        text = path.read_text()
        require(text.count(old) == 1, 'Unexpected settings: ' + path.name)
        texts[path] = text.replace(old, new)
    if mode == 'check':
        return {'ready': True, 'files': [path.name for path in CHANGES]}
    BACKUP.mkdir(mode=0o700)
    for path in CHANGES:
        shutil.copy2(path, BACKUP / path.name)
        os.chmod(BACKUP / path.name, 0o400)
    try:
        for path, text in texts.items():
            write(path, text.encode())
        recreate(compose)
        after = inspect()
        require(environment(after) == {**environment(before), KEY: NODES[1]}, 'Other settings changed')
        require(shape(after) == shape(before), 'The container changed')
    except BaseException:
        restore(compose)
        print(json.dumps({'applied': False, 'restored': True}), file=sys.stderr)
        raise
    return {'applied': True, 'backup': str(BACKUP)}


def interrupted(number, _frame):
    raise InterruptedError('Interrupted by signal ' + str(number))


if __name__ == '__main__':
    require(sys.argv[1:] in [['check'], ['apply'], ['rollback']], 'Unexpected arguments')
    for item in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        signal.signal(item, interrupted)
    with ExitStack() as stack:
        for name in LOCKS:
            lock = stack.enter_context(open(name, 'a+'))
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                print(json.dumps({'status': 'publication_busy'}), file=sys.stderr)
                sys.exit(75)
        print(json.dumps(switch(sys.argv[1])))
