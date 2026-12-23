"""Switch the own cashier on test coins on or off. Both programs are installed first and stay as they are.

Usage: configure.py check|apply <account UUID>[,<account UUID>...]
       configure.py rollback [now]   also finishes an interrupted apply; "now" does not wait for paid matches
       configure.py backup        after apply: a full backup with the money of the games, restored once as a check
Settings and keys are compared and copied, never printed. The database is never restored over the running one.
The new backup program stays after a rollback: the money of the games stays in the database, and the old program would skip it silently.
"""
from contextlib import ExitStack, suppress
from pathlib import Path
import fcntl
import hashlib
import json
import os
import re
import shutil
import signal
import stat
import subprocess
import sys
import time

NAME = 'cashier-test-20261223-v1'
ROOT = Path(__file__).resolve().parent
LIVE = Path('/opt/royal')
BACKUP = Path('/opt/royal-backups') / NAME
SECRETS = Path('/opt/royal-payment-secrets')
OPERATIONS = Path('/opt/royal-finance/deployment/finance/operations.py')
BACKUPS = Path('/opt/royal-finance-backups')
COMPOSE = 'compose.cashier-test.yaml'
ACCOUNTS = 'CHAIN_GATEWAY_TRIAL_ACCOUNT_IDS'
# A dropped connection must end in a restore, not in a half-switched server.
SIGNALS = [signal.SIGTERM, signal.SIGINT, signal.SIGHUP]
UUID = r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'
LOCKS = ['/opt/royal-releases/themed-publish.lock', '/opt/royal/.client-presentation-deploy.lock',
         '/opt/royal-game-modules-state/module.lock']
# The game first: it creates the schema of the money in the games, which the payment service then fills.
SERVICES = {'game': 'royal-game-1', 'payments': 'royal-payments-1'}
PROGRAMS = {'game': ('dist-server/index.js', 'CASH_GAMES_ENABLED'), 'payments': ('dist-server/payments.js', 'CHAIN_GATEWAY_TEST_NETWORK_ENABLED')}
KEYS = {'cashier-gas-key', 'cashier-payout-key', 'cashier-sender-key'}
FILES = KEYS | {'cashier-networks.json', 'cashier-telegram-token'}
QUERY = """const fs=require('node:fs');const {Client}=require('/app/node_modules/pg');const env=process.env;
const s=n=>env[n+'_FILE']?fs.readFileSync(env[n+'_FILE'],'utf8').trim():env[n];const url=s('DATABASE_URL');
const c=new Client(Object.assign(url?{connectionString:url}:{host:env.PGHOST,port:Number(env.PGPORT||5432),database:env.PGDATABASE,user:env.PGUSER,password:s('PGPASSWORD')},
{statement_timeout:5000,ssl:env.PGSSLMODE==='verify-full'?{rejectUnauthorized:true,...(env.PGSSLROOTCERT?{ca:fs.readFileSync(env.PGSSLROOTCERT,'utf8')}:{})}:false}));
(async()=>{await c.connect();await c.query('BEGIN READ ONLY');const r=await c.query("SELECT (SELECT count(*) FROM royal_game.combat_matches WHERE state='active')+(SELECT count(*) FROM royal_game.virtual_pvp_holds WHERE state='held') AS active,(SELECT count(*) FROM royal_game.accounts WHERE id=ANY($1)) AS accounts,to_regnamespace('royal_cash') IS NOT NULL AS cash",[process.argv[2]?process.argv[2].split(','):[]]);
console.log(JSON.stringify(r.rows[0]));await c.end();})().catch(()=>process.exit(1));"""


def require(value, message):
    if not value:
        raise RuntimeError(message)


def digest(path):
    require(path.is_file() and not path.is_symlink(), 'Unsafe file: ' + path.name)
    return hashlib.sha256(path.read_bytes()).hexdigest()


def run(args, **kwargs):
    return subprocess.run(args, check=True, text=True, capture_output=True, cwd=LIVE, timeout=300, **kwargs).stdout


def inspect(name):
    return json.loads(run(['docker', 'inspect', name]))[0]


def environment(row):
    return dict(item.split('=', 1) for item in row['Config']['Env'])


def shape(row):
    """What must not change besides the settings: the image, the mounts but the new secrets, the networks and the limits."""
    host = row['HostConfig']
    return {'image': row['Image'], 'networks': sorted(row['NetworkSettings']['Networks']), 'ports': host['PortBindings'], 'user': row['Config']['User'],
            'mounts': sorted((m['Type'], m['Source'], m['Destination'], m['RW']) for m in row['Mounts'] if Path(m['Source']).name not in FILES),
            'limits': [host['Memory'], host['NanoCpus'], host['CpuShares'], host['ReadonlyRootfs'], host['CapDrop'], host['SecurityOpt']],
            'restart': host['RestartPolicy'], 'command': [row['Config']['Cmd'], row['Config']['Entrypoint']]}


def files_of(row):
    names = row['Config']['Labels']['com.docker.compose.project.config_files'].split(',')
    require(all(Path(n).parent == LIVE and Path(n).name.startswith('compose') for n in names), 'Unexpected Compose files')
    return names


def other_settings(text):
    return [row for row in text.splitlines() if not row.startswith(ACCOUNTS + '=')]


def with_accounts(text, ids):
    """The .env with the accounts of the test in one line; every other line stays."""
    require(sum(row.startswith(ACCOUNTS + '=') for row in text.splitlines()) <= 1, 'Duplicate account setting')
    return '\n'.join([*other_settings(text), ACCOUNTS + '=' + ','.join(ids)]) + '\n'


def previous_settings():
    """The very bytes from before the switch, or, when others changed settings since, the present file without the accounts."""
    now, saved = (LIVE / '.env').read_text(), BACKUP / '.env'
    if saved.is_file() and other_settings(saved.read_text()) == other_settings(now):
        return saved.read_bytes()
    return ('\n'.join(other_settings(now)) + '\n').encode()


def settings(config, service):
    return {key: str(value) for key, value in (config['services'][service].get('environment') or {}).items() if value is not None}


def without(config, added):
    """The rendered configuration without what this release adds, to compare the rest."""
    copy = json.loads(json.dumps(config))
    for service, keys in added.items():
        for key in keys:
            (copy['services'][service].get('environment') or {}).pop(key, None)
        row = copy['services'][service]
        row['secrets'] = [item for item in row.get('secrets') or [] if not item['source'].startswith('cashier_')]
    copy['secrets'] = {key: value for key, value in (copy.get('secrets') or {}).items() if not key.startswith('cashier_')}
    return copy


def rendered(files, envfile):
    args = ['docker', 'compose', '--project-directory', str(LIVE), '--env-file', str(envfile)]
    for name in files:
        args += ['-f', str(name)]
    return json.loads(run(args + ['config', '--format', 'json']))


def additions(files, envfile, overlay, service, running):
    """Render the files of one service with the overlay. Only the new settings may differ from what runs."""
    now, planned = rendered(files, LIVE / '.env'), rendered([*files, overlay], envfile)
    added = {name: sorted(key for key, value in settings(planned, name).items() if settings(now, name).get(key) != value) for name in SERVICES}
    require(all(key == 'CASH_GAMES_ENABLED' for key in added['game']) and all(key.startswith('CHAIN_GATEWAY_') for key in added['payments']), 'Other settings would change')
    require(not any(key in settings(now, name) for name in SERVICES for key in added[name]), 'The cashier already has settings')
    # A service without secrets has no such key when rendered; both sides are compared in one form.
    require(without(planned, added) == without(now, added), 'Other parts of the services would change')
    require(all(running.get(key) == value for key, value in settings(now, service).items()), 'Running settings differ from the files: ' + service)
    same_image(now, service, inspect(SERVICES[service]))
    return {key: settings(planned, service)[key] for key in added[service]}


def same_image(config, service, row):
    """A restart takes the program from the tag, so the tag must still name what runs."""
    tag = config['services'][service].get('image') or 'royal-' + service
    require(json.loads(run(['docker', 'image', 'inspect', tag]))[0]['Id'] == row['Image'], 'Image tag moved: ' + service)


def matches(ids):
    return json.loads(run(['docker', 'exec', '-i', SERVICES['game'], 'node', '-', ','.join(ids)], input=QUERY))


def secrets():
    for name in sorted(FILES):
        path = SECRETS / name
        require(path.is_file() and not path.is_symlink(), 'Missing secret file: ' + name)
        info = path.stat()
        require(info.st_uid == 1000 and stat.S_IMODE(info.st_mode) == 0o400, 'Wrong owner or permissions: ' + name)
        if name in KEYS:
            require(re.fullmatch(r'(?:0x)?[0-9a-fA-F]{64}\s*', path.read_text()), 'Not a key: ' + name)
    require(len({(SECRETS / name).read_text().strip().removeprefix('0x').lower() for name in KEYS}) == len(KEYS), 'Every purpose needs a key of its own')
    networks = json.loads((SECRETS / 'cashier-networks.json').read_text())['networks']
    require([(row['id'], row['chainId']) for row in networks] == [('base-sepolia', 84532)], 'Only the test network is allowed')


def swap(source, target, like=None):
    """Replace a file in one step with the owner and permissions of the one it replaces."""
    info = (like or target).stat()
    os.chown(source, info.st_uid, info.st_gid)
    os.chmod(source, info.st_mode & 0o777)
    os.replace(source, target)


def recreate(service, files):
    args = ['docker', 'compose', '--env-file', str(LIVE / '.env')]
    for name in files:
        args += ['-f', str(name)]
    run(args + ['up', '-d', '--no-deps', '--no-build', '--pull', 'never', '--force-recreate', service])
    deadline = time.monotonic() + 240
    while time.monotonic() < deadline:
        state = inspect(SERVICES[service])['State']
        if state.get('Health', {}).get('Status') == 'healthy':
            return
        time.sleep(2)
    raise RuntimeError('Service did not become healthy: ' + service)


def untouched(service):
    """Runs without the cashier and needs no restart."""
    try:
        row = inspect(SERVICES[service])
        return row['State']['Running'] and row['State']['Health']['Status'] == 'healthy' and all(Path(n).name != COMPOSE for n in files_of(row))
    except (subprocess.CalledProcessError, KeyError, RuntimeError):
        return False


def restore(files):
    """The settings before the switch. Accounts, ledgers and the money in the games stay in the database."""
    for number in SIGNALS:
        signal.signal(number, signal.SIG_IGN)
    before = previous_settings()
    if (LIVE / '.env').read_bytes() != before:
        copy = LIVE / ('.' + NAME + '-env')
        copy.unlink(missing_ok=True)
        with os.fdopen(os.open(copy, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'wb') as output:
            output.write(before)
        swap(copy, LIVE / '.env')
    failed = []
    for service in ['payments', 'game']:
        try:
            if not untouched(service):
                recreate(service, files[service])
        except (RuntimeError, subprocess.SubprocessError):
            failed.append(service)
    require(not failed, 'Not running as before, repeat the rollback: ' + ', '.join(failed))
    for path in [LIVE / COMPOSE, LIVE / ('.' + COMPOSE), OPERATIONS.with_name('.' + NAME), ROOT / 'planned.env']:
        path.unlink(missing_ok=True)


def put_away(word):
    if BACKUP.exists():
        BACKUP.rename(BACKUP.with_name(NAME + '-' + word + '-' + str(time.time_ns())))


def persistent():
    rows = run(['docker', 'ps', '--no-trunc', '--filter', 'label=com.docker.compose.project=royal', '--format', '{{.Names}} {{.ID}}']).splitlines()
    return {name: identity for name, identity in (row.split() for row in rows) if name not in SERVICES.values()}


def switch(mode, ids):
    manifest = json.loads((ROOT / 'install-manifest.json').read_text())
    for name, value in manifest['files'].items():
        require(digest(ROOT / name) == value, 'Reviewed file differs: ' + name)
    before = {service: inspect(name) for service, name in SERVICES.items()}
    require(all(row['State']['Health']['Status'] == 'healthy' for row in before.values()), 'Service is not healthy')
    for service, (program, word) in PROGRAMS.items():
        require(subprocess.run(['docker', 'exec', SERVICES[service], 'grep', '-q', word, program]).returncode == 0, 'Install the program first: ' + service)
    state = matches(ids)
    require(int(state['accounts']) == len(ids), 'An account does not exist')
    require(not (LIVE / COMPOSE).exists() and not BACKUP.exists(), 'The switch was already applied or was interrupted: rollback first')
    require(digest(OPERATIONS) in [manifest['operationsBefore'], manifest['files']['operations.py']], 'Another backup program is installed')
    secrets()
    files, others = {service: files_of(row) for service, row in before.items()}, persistent()
    envfile = ROOT / 'planned.env'
    envfile.unlink(missing_ok=True)
    with os.fdopen(os.open(envfile, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'w') as output:
        output.write(with_accounts((LIVE / '.env').read_text(), ids))
    try:
        added = {service: additions(files[service], envfile, ROOT / COMPOSE, service, environment(before[service])) for service in SERVICES}
        report = {'mode': mode, 'accounts': len(ids), 'added': {service: sorted(row) for service, row in added.items()},
                  'activeMatches': int(state['active']), 'onlyCashierSettingsChange': True}
        if mode == 'check':
            return report
        require(int(state['active']) == 0, 'Paid matches are active; retry later')
        try:
            BACKUP.mkdir(mode=0o700)
            (BACKUP / 'files.json').write_text(json.dumps(files))
            shutil.copy2(LIVE / '.env', BACKUP / '.env')
            shutil.copy2(OPERATIONS, BACKUP / 'operations.py')
            shutil.copy2(ROOT / 'operations.py', OPERATIONS.with_name('.' + NAME))
            swap(OPERATIONS.with_name('.' + NAME), OPERATIONS)
            shutil.copy2(ROOT / COMPOSE, LIVE / ('.' + COMPOSE))
            swap(LIVE / ('.' + COMPOSE), LIVE / COMPOSE, like=LIVE / 'compose.payments.yaml')
            swap(envfile, LIVE / '.env')
            for service in SERVICES:
                recreate(service, [*files[service], LIVE / COMPOSE])
                row = inspect(SERVICES[service])
                require(environment(row) == {**environment(before[service]), **added[service]}, 'Settings differ after restart: ' + service)
                require(shape(row) == shape(before[service]), 'Container shape changed: ' + service)
        except BaseException:
            restore(files)
            put_away('failed')
            print(json.dumps({'applied': False, 'restored': True}), file=sys.stderr)
            raise
        # The cashier is on by now, so a neighbour that restarted by itself is reported and undoes nothing.
        after = persistent()
        return {**report, 'applied': True, 'otherServicesChanged': sorted(n for n in {*others, *after} if others.get(n) != after.get(n)), 'backup': str(BACKUP)}
    finally:
        envfile.unlink(missing_ok=True)


def files_before(service):
    """The Compose files of the service without this release, also when an interrupted restart left no container."""
    try:
        names = files_of(inspect(SERVICES[service]))
    except subprocess.CalledProcessError:
        names = json.loads((BACKUP / 'files.json').read_text())[service]
    return [name for name in names if Path(name).name != COMPOSE]


def rollback(now=False):
    require(BACKUP.exists() or (LIVE / COMPOSE).exists(), 'The switch is not applied')
    if not now:
        try:
            active = int(matches([])['active'])
        except subprocess.SubprocessError:
            raise RuntimeError('The game does not answer, paid matches are unknown: use "rollback now"') from None
        require(active == 0, 'Paid matches are active; retry later or use "rollback now"')
    files = {service: files_before(service) for service in SERVICES}
    for service, container in SERVICES.items():
        with suppress(subprocess.CalledProcessError):
            same_image(rendered(files[service], LIVE / '.env'), service, inspect(container))
    restore(files)
    put_away('rolled-back')
    return {'rolledBack': True, 'databaseChanged': False, 'backupProgramKept': True}


def backup():
    """Without the publication locks: the hourly service makes the backup, the daily one restores it into a closed container."""
    started = time.time()
    run_long = lambda unit: subprocess.run(['systemctl', 'start', unit], check=True, timeout=1500)
    run_long('royal-finance-backup.service')
    newest = max(BACKUPS.glob('finance-*.dump.json'), key=lambda path: path.stat().st_mtime)
    metadata = json.loads(newest.read_text())
    require(newest.stat().st_mtime >= started and 'royal_cash' in metadata['schemas'], 'The new backup does not hold the money of the games')
    run_long('royal-finance-restore.service')
    return {'backup': metadata['file'], 'schemas': metadata['schemas'], 'cashTables': sum(name.startswith('royal_cash.') for name in metadata['all_tables']), 'restoredAsCheck': True}


def main(args):
    mode = args[0] if args else ''
    if mode in ['check', 'apply']:
        require(len(args) == 2 and re.fullmatch(UUID + '(?:,' + UUID + ')*', args[1]), 'Name the accounts of the test')
        ids = args[1].split(',')
        require(len(set(ids)) == len(ids), 'An account is named twice')
    else:
        require(args in [['rollback'], ['rollback', 'now'], ['backup']], 'Unexpected arguments')
    require(ROOT == Path('/opt/royal-releases') / NAME, 'Unexpected release path')
    if mode == 'backup':
        return backup()
    with ExitStack() as stack:
        for name in LOCKS:
            require(not Path(name).is_symlink(), 'Unsafe lock')
            lock = stack.enter_context(open(name, 'a+'))
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                print(json.dumps({'status': 'publication_busy'}), file=sys.stderr)
                sys.exit(75)
        return rollback(args[1:] == ['now']) if mode == 'rollback' else switch(mode, ids)


def interrupted(number, _frame):
    raise InterruptedError('Interrupted by signal ' + str(number))


if __name__ == '__main__':
    for item in SIGNALS:
        signal.signal(item, interrupted)
    print(json.dumps(main(sys.argv[1:])))
