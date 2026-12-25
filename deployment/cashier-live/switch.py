"""Move the own cashier of the server from test coins to real money, or give it new settings afterwards. See README.md.

Usage: switch.py check            shows what would change and a code; changes nothing
       switch.py apply <code>     does exactly what was shown
       switch.py rollback         back to the test coins, only while no player has an address for real money; also finishes an interrupted run

The new settings and keys lie in /opt/royal-payment-secrets/next. They are compared, moved and never printed.
Nothing is deleted from the database: the journal of the test coins is put aside under another name.
"""
from contextlib import ExitStack, suppress
from pathlib import Path
import fcntl
import hashlib
import json
import os
import re
import signal
import stat
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parent
LIVE = Path('/opt/royal')
STATE = Path('/opt/royal-backups/cashier-live')
SECRETS = Path('/opt/royal-payment-secrets')
NEXT = SECRETS / 'next'
TEST, OVERLAY = 'compose.cashier-test.yaml', 'compose.cashier-live.yaml'
DATABASE = 'royal-finance-sim-finance-db-1'
SIGNALS = [signal.SIGTERM, signal.SIGINT, signal.SIGHUP]
UUID = r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'
LOCKS = ['/opt/royal-releases/themed-publish.lock', '/opt/royal/.client-presentation-deploy.lock',
         '/opt/royal-game-modules-state/module.lock']
# The game first: it creates the schema of the money in the games, which the payment service then fills.
SERVICES = {'game': 'royal-game-1', 'payments': 'royal-payments-1'}
FILES = {'networks.json': 'CHAIN_GATEWAY_CONFIG_FILE', 'gas-key': 'CHAIN_GATEWAY_GAS_KEY_FILE', 'sender-key': 'CHAIN_GATEWAY_SAFE_SENDER_KEY_FILE',
         'telegram-token': 'CHAIN_GATEWAY_TELEGRAM_TOKEN_FILE', 'misttrack-key': 'MISTTRACK_API_KEY_FILE'}
SIGNERS = {'turnkey-key.json': ('turnkey', 'TURNKEY_API_KEY_FILE'), 'signer-secret': ('signingServer', 'PAYOUT_SIGNER_SECRET_FILE')}
NODES = {'primary': '_PRIMARY', 'secondary': '_SECONDARY', 'primary-spare': '_PRIMARY_SPARE', 'secondary-spare': '_SECONDARY_SPARE'}
ROOT_USER, SERVICE_USER = 0, 1000
SETTINGS = {'accounts', 'minDepositUnits', 'payoutsOpen'}


def require(value, message):
    if not value:
        raise RuntimeError(message)


def run(args, **kwargs):
    return subprocess.run(args, check=True, text=True, capture_output=True, cwd=LIVE, timeout=300, **kwargs).stdout


def inspect(name):
    return json.loads(run(['docker', 'inspect', name]))[0]


def environment(row):
    return dict(item.split('=', 1) for item in row['Config']['Env'])


def shape(row):
    """What must not change besides the settings: the image, the mounts but the secrets of the cashier, the networks and the limits."""
    host = row['HostConfig']
    return {'image': row['Image'], 'networks': sorted(row['NetworkSettings']['Networks']), 'ports': host['PortBindings'], 'user': row['Config']['User'],
            'mounts': sorted((m['Type'], m['Source'], m['Destination'], m['RW']) for m in row['Mounts'] if not Path(m['Destination']).name.startswith('cashier_')),
            'limits': [host['Memory'], host['NanoCpus'], host['CpuShares'], host['ReadonlyRootfs'], host['CapDrop'], host['SecurityOpt']],
            'restart': host['RestartPolicy'], 'command': [row['Config']['Cmd'], row['Config']['Entrypoint']]}


def files_of(row):
    names = [Path(n) for n in row['Config']['Labels']['com.docker.compose.project.config_files'].split(',')]
    require(all(n.parent == LIVE and n.name.startswith('compose') for n in names), 'Unexpected Compose files')
    return names


def compose(files):
    return ['docker', 'compose', '--project-directory', str(LIVE), '--env-file', str(LIVE / '.env'), *(part for name in files for part in ['-f', str(name)])]


def rendered(files):
    return json.loads(run([*compose(files), 'config', '--format', 'json']))


def sql(text):
    """As the administrator of the database, whose password never leaves its container."""
    try:
        return run(['docker', 'exec', '-i', DATABASE, 'sh', '-c', 'export PGPASSWORD="$(cat /run/secrets/finance_admin_password)"; '
                    'exec psql -X -qAt -v ON_ERROR_STOP=1 -h 127.0.0.1 -U finance_schema_owner -d royal_finance_sim'], input=text).strip()
    except subprocess.CalledProcessError as error:
        raise RuntimeError('The database refused: ' + (error.stderr or '').strip().splitlines()[0][:200] if error.stderr else 'The database did not answer') from None


def script(name, stamp):
    require(re.fullmatch(r'\d{14}', stamp), 'Unexpected time of the switch')
    return (ROOT / name).read_text().replace('STAMP', stamp)


def journal():
    """Which money the journal holds, and the networks where players already have addresses."""
    if sql("SELECT to_regclass('royal_payments.chain_ledger_environment') IS NOT NULL") != 't':
        return {'environment': None, 'networks': []}
    return json.loads(sql("SELECT json_build_object('environment',(SELECT environment FROM royal_payments.chain_ledger_environment),"
                          "'networks',(SELECT coalesce(json_agg(DISTINCT network),'[]') FROM royal_payments.chain_addresses))"))


def active_matches():
    return int(sql("SELECT (SELECT count(*) FROM royal_game.combat_matches WHERE state='active')+(SELECT count(*) FROM royal_game.virtual_pvp_holds WHERE state='held')"))


def read_new():
    """The files of the new settings: complete, nothing besides, closed to everyone but the service."""
    require(NEXT.is_dir() and not NEXT.is_symlink(), 'No new settings in ' + str(NEXT))
    folder = NEXT.stat()
    require(folder.st_uid == ROOT_USER and stat.S_IMODE(folder.st_mode) == 0o700, 'The folder of the new settings must be closed (root, 0700)')
    names = {path.name for path in NEXT.iterdir()}
    require({'networks.json', 'settings.json'} <= names, 'networks.json and settings.json are required')
    networks, chosen = (json.loads((NEXT / name).read_text()) for name in ['networks.json', 'settings.json'])
    ids = [row['id'] for row in networks['networks']]
    require(ids and all(re.fullmatch(r'[a-z][a-z0-9-]{1,30}', name) for name in ids), 'Unexpected network')
    mounted = {**FILES, **{name: word for name, (block, word) in SIGNERS.items() if block in networks},
               **{f'rpc-{network}-{end}': 'CHAIN_GATEWAY_RPC_' + network.upper().replace('-', '_') + word + '_FILE' for network in ids for end, word in NODES.items()}}
    require(names == {*mounted, 'settings.json'}, 'Files differ from the settings. Missing: ' + (', '.join(sorted({*mounted} - names)) or 'none')
            + '. Not needed: ' + (', '.join(sorted(names - {*mounted, 'settings.json'})) or 'none'))
    for name in names:
        info = (NEXT / name).lstat()
        require(stat.S_ISREG(info.st_mode) and info.st_size and info.st_uid == SERVICE_USER and stat.S_IMODE(info.st_mode) == 0o400, 'Wrong owner, permissions or size: ' + name)
    secret = lambda path: path.read_text().strip().removeprefix('0x').lower()
    keys = [secret(NEXT / name) for name in ['gas-key', 'sender-key']]
    require(all(re.fullmatch(r'[0-9a-f]{64}', key) for key in keys) and len({*keys}) == 2, 'gas-key and sender-key must be two different keys')
    # The keys of the test lay about in tests and rehearsals.
    require(not {*keys} & {secret(path) for path in SECRETS.glob('cashier-*-key')}, 'A key of the test coins never touches real money')
    require(set(chosen) == SETTINGS and type(chosen['payoutsOpen']) is bool and re.fullmatch(r'[1-9]\d{0,12}', str(chosen['minDepositUnits'])), 'settings.json: accounts, minDepositUnits, payoutsOpen')
    accounts = chosen['accounts']
    require(accounts == 'all' or type(accounts) is list and accounts and len({*accounts}) == len(accounts)
            and all(type(one) is str and re.fullmatch(UUID, one) for one in accounts), 'settings.json: accounts is "all" or a list of account ids')
    if accounts != 'all':
        listed = ','.join("'" + one + "'" for one in accounts)
        require(int(sql(f'SELECT count(*) FROM royal_game.accounts WHERE id IN ({listed})')) == len(accounts), 'An account does not exist')
    return mounted, chosen, ids


def overlay(folder, mounted, chosen):
    """The Compose file of the cashier on real money. JSON is YAML too; no secret is in it."""
    source = lambda name: 'cashier_live_' + re.sub(r'[^a-z0-9]', '_', name)
    values = {'CHAIN_GATEWAY_ENABLED': 'true', 'CHAIN_GATEWAY_GAMES_ENABLED': 'true', 'CHAIN_GATEWAY_AUTO_APPROVE_ENABLED': 'false',
              'CHAIN_GATEWAY_MAINNET_PAYOUTS_ENABLED': 'true' if chosen['payoutsOpen'] else 'false', 'CHAIN_GATEWAY_MIN_DEPOSIT_UNITS': str(chosen['minDepositUnits']),
              **({} if chosen['accounts'] == 'all' else {'CHAIN_GATEWAY_TRIAL_ACCOUNT_IDS': ','.join(chosen['accounts'])}),
              **{word: '/run/secrets/' + source(name) for name, word in mounted.items()}}
    return {'services': {'game': {'environment': {'CASH_GAMES_ENABLED': 'true'}}, 'payments': {'environment': values, 'secrets': sorted(source(name) for name in mounted)}},
            'secrets': {source(name): {'file': str(folder / name)} for name in sorted(mounted)}}


def write(path, data, mode=0o600):
    """In one step, so that nobody ever reads half a file."""
    copy = path.with_name('.' + path.name + '.new')
    copy.unlink(missing_ok=True)
    with os.fdopen(os.open(copy, os.O_WRONLY | os.O_CREAT | os.O_EXCL, mode), 'wb') as output:
        output.write(data)
        output.flush()
        os.fsync(output.fileno())
    os.replace(copy, path)


def settings(config, service):
    return {key: str(value) for key, value in (config['services'][service].get('environment') or {}).items() if value is not None}


def rest(config, added):
    """The rendered configuration without the cashier, to compare everything else."""
    copy = json.loads(json.dumps(config))
    for service in SERVICES:
        row = copy['services'][service]
        for key in added[service]:
            (row.get('environment') or {}).pop(key, None)
        row['secrets'] = [item for item in row.get('secrets') or [] if not item['source'].startswith('cashier_')]
    copy['secrets'] = {key: value for key, value in (copy.get('secrets') or {}).items() if not key.startswith('cashier_')}
    return copy


def expected(files, planned, before):
    """The settings each service will have. Only those of the cashier may differ from the files that run now."""
    result = {}
    for service in SERVICES:
        bare, new = rendered(files[service]), rendered([*files[service], planned])
        added = {name: {key: value for key, value in settings(new, name).items() if settings(bare, name).get(key) != value} for name in SERVICES}
        require(not any(key in settings(bare, name) for name in SERVICES for key in added[name]), 'Another file already has settings of the cashier')
        require(rest(new, added) == rest(bare, added), 'Other parts of the services would change')
        running = environment(before[service])
        require(all(running.get(key) == value for key, value in settings(bare, service).items()), 'Running settings differ from the files: ' + service)
        tag = bare['services'][service].get('image') or 'royal-' + service
        require(json.loads(run(['docker', 'image', 'inspect', tag]))[0]['Id'] == before[service]['Image'], 'Image tag moved: ' + service)
        result[service] = added[service]
    return result


def cashier_settings(files, row):
    """The settings the present overlay gives the service: they leave together with it."""
    present = [LIVE / name for name in [TEST, OVERLAY] if LIVE / name in files_of(row)]
    service = row['Config']['Labels']['com.docker.compose.service']
    bare = settings(rendered(files), service)
    return {key for key, value in settings(rendered([*files, *present]), service).items() if bare.get(key) != value}


def judged(files, planned):
    """The program itself reads the new settings and keys, in a container of its own that knows no database."""
    require(subprocess.run(['docker', 'exec', SERVICES['payments'], 'grep', '-q', 'check-settings', 'dist-server/payments.js']).returncode == 0,
            'Install the payment service that can check its settings first')
    args = [*compose([*files['payments'], planned]), 'run', '--rm', '--no-deps', '-T', '--pull', 'never', '-e', 'PGHOST=127.0.0.1', '-e', 'PGPORT=1',
            'payments', 'node', 'dist-server/payments.js', '--check-settings']
    done = subprocess.run(args, text=True, capture_output=True, cwd=LIVE, timeout=120)
    try:
        answer = json.loads(done.stdout.strip().splitlines()[-1])
    except (IndexError, ValueError):
        raise RuntimeError('The payment service did not judge the settings') from None
    require('error' not in answer, 'The payment service would not start: ' + str(answer.get('error')))
    require(done.returncode == 0 and answer['environment'] == 'mainnet', 'These are not settings for real money')
    require(answer['telegram'] and answer['sanctions'] and answer['ownerWithdrawals'] and answer['signer'], 'Notices, sanctions lists, a signer and the key of the owner\'s withdrawals are required')
    wrong = [row['id'] for row in answer['networks'] if row.get('payoutError') or not row['payout'] or not row['collects'] or not row['spareNodes']]
    require(not wrong, 'Payouts, sweeps or spare nodes are missing in: ' + ', '.join(wrong))
    return answer


def persistent():
    rows = run(['docker', 'ps', '--no-trunc', '--filter', 'label=com.docker.compose.project=royal', '--format', '{{.Names}} {{.ID}}']).splitlines()
    return {name: identity for name, identity in (row.split() for row in rows) if name not in SERVICES.values()}


def stop():
    for name in reversed(SERVICES.values()):
        with suppress(subprocess.CalledProcessError):
            run(['docker', 'stop', '-t', '60', name])


def start(service, files):
    run([*compose(files), 'up', '-d', '--no-deps', '--no-build', '--pull', 'never', '--force-recreate', service])
    deadline = time.monotonic() + 240
    while time.monotonic() < deadline:
        if inspect(SERVICES[service])['State'].get('Health', {}).get('Status') == 'healthy':
            return
        time.sleep(2)
    raise RuntimeError('Service did not become healthy: ' + service)


def plan():
    require(not (STATE / 'running.json').exists(), 'The last run was interrupted: rollback first')
    before = {service: inspect(name) for service, name in SERVICES.items()}
    require(all(row['State']['Health']['Status'] == 'healthy' for row in before.values()), 'Service is not healthy')
    held = journal()
    first = held['environment'] == 'test'
    require(held['environment'] in ['test', 'mainnet'], 'The journal of the cashier is not known')
    names = {service: files_of(row) for service, row in before.items()}
    require(all(LIVE / (TEST if first else OVERLAY) in row for row in names.values()), 'The running services and the journal disagree about the money')
    files = {service: [name for name in row if name.name not in [TEST, OVERLAY]] for service, row in names.items()}
    mounted, chosen, ids = read_new()
    gone = [] if first else sorted({*held['networks']} - {*ids})
    require(not gone, 'Players have addresses in a network that is not in the new settings: ' + ', '.join(gone))
    STATE.mkdir(mode=0o700, parents=True, exist_ok=True)
    planned = STATE / OVERLAY
    write(planned, json.dumps(overlay(NEXT, mounted, chosen), indent=1).encode())
    try:
        added, answer = expected(files, planned, before), judged(files, planned)
    finally:
        planned.unlink()
    kept = {service: {key: value for key, value in environment(row).items() if key not in cashier_settings(files[service], row)} for service, row in before.items()}
    digests = {path.name: hashlib.sha256(path.read_bytes()).hexdigest() for path in sorted(NEXT.iterdir())}
    seen = [first, digests, {service: [row['Id'], environment(row)] for service, row in before.items()}, [(ROOT / name).read_text() for name in ['switch.sql', 'restore.sql']]]
    code = hashlib.sha256(json.dumps(seen, sort_keys=True).encode()).hexdigest()[:8]
    restarts = list(SERVICES) if first else ['payments']
    report = {'code': code, 'change': 'from test coins to real money, with an empty journal' if first else 'new settings, the journal stays', 'restarts': restarts,
              'settings': answer, 'activeMatches': active_matches() if first else None}
    return {'report': report, 'code': code, 'first': first, 'restarts': restarts, 'before': before, 'names': names, 'files': files, 'mounted': mounted, 'chosen': chosen, 'added': added, 'kept': kept}


def check():
    return plan()['report']


def apply(code):
    p = plan()
    require(code == p['code'], 'Something changed since the check: check again')
    require(not p['report']['activeMatches'], 'Paid matches are active; retry later')
    stamp, others = time.strftime('%Y%m%d%H%M%S', time.gmtime()), persistent()
    folder = SECRETS / ('live-' + stamp)
    require(not folder.exists(), 'Two runs in one second')
    # Written before anything changes: a rollback reads it after an interruption of any kind.
    present = LIVE / OVERLAY
    note = {'stamp': stamp, 'first': p['first'], 'names': {service: [str(n) for n in row] for service, row in p['names'].items()}, 'restarts': p['restarts'],
            'overlay': present.read_text() if present.exists() else None}
    write(STATE / 'running.json', json.dumps(note).encode())
    try:
        NEXT.rename(folder)
        if p['first']:
            stop()
            require(active_matches() == 0, 'A paid match began meanwhile; retry later')
            sql(script('switch.sql', stamp))
        write(present, json.dumps(overlay(folder, p['mounted'], p['chosen']), indent=1).encode())
        for service in p['restarts']:
            start(service, [*p['files'][service], present])
            row = inspect(SERVICES[service])
            require(environment(row) == {**p['kept'][service], **p['added'][service]}, 'Settings differ after the restart: ' + service)
            require(shape(row) == shape(p['before'][service]), 'Container shape changed: ' + service)
        require(journal()['environment'] == 'mainnet', 'The journal is not one of real money')
    except BaseException:
        restore()
        raise
    write(STATE / (stamp + '.json'), json.dumps(note).encode())
    (STATE / 'running.json').unlink()
    after = persistent()
    return {'applied': True, 'settings': p['report']['settings'], 'folder': str(folder), 'testJournalKeptAs': 'royal_payments_test_' + stamp if p['first'] else None,
            'otherServicesChanged': sorted(n for n in {*others, *after} if others.get(n) != after.get(n))}


def restore():
    """Undo what running.json names, from whatever point it was left at. May be repeated."""
    for number in SIGNALS:
        signal.signal(number, signal.SIG_IGN)
    note = json.loads((STATE / 'running.json').read_text())
    stamp, folder, present = note['stamp'], SECRETS / ('live-' + note['stamp']), LIVE / OVERLAY
    names = {service: [Path(n) for n in row] for service, row in note['names'].items()}
    if note['first'] and sql(f"SELECT to_regnamespace('royal_payments_test_{stamp}') IS NOT NULL") == 't':
        stop()
        try:
            sql(script('restore.sql', stamp))
        except RuntimeError as error:
            require(journal()['networks'], str(error))
            # Money may already be on its way to a player's address, so the new cashier runs on and is repaired with new settings.
            for service, row in names.items():
                start(service, [*(n for n in row if n.name not in [TEST, OVERLAY]), present])
            (STATE / 'running.json').rename(STATE / (stamp + '.json'))
            raise RuntimeError('A player already has an address for real money: the new cashier stays on') from None
    if note['overlay'] is None:
        present.unlink(missing_ok=True)
    else:
        write(present, note['overlay'].encode())
    failed = []
    for service in reversed(note['restarts']):
        try:
            start(service, names[service])
        except (RuntimeError, subprocess.SubprocessError):
            failed.append(service)
    require(not failed, 'Not running as before, repeat the rollback: ' + ', '.join(failed))
    if folder.exists() and not NEXT.exists():
        folder.rename(NEXT)
    (STATE / 'running.json').rename(STATE / ('undone-' + stamp + '.json'))
    print(json.dumps({'restored': True}), file=sys.stderr)


def rollback():
    running = STATE / 'running.json'
    if not running.exists():
        done = sorted(path for path in STATE.glob('[0-9]*.json') if json.loads(path.read_text())['first'])
        require(done, 'The switch is not applied')
        require(len(list(STATE.glob('[0-9]*.json'))) == 1, 'Settings were changed since the switch')
        require(not journal()['networks'], 'Players have addresses for real money: the test coins cannot come back')
        require(active_matches() == 0, 'Paid matches are active; retry later')
        note = json.loads(done[0].read_text())
        # Other releases may have added files of their own since.
        note['names'] = {service: [str(LIVE / TEST) if n == LIVE / OVERLAY else str(n) for n in files_of(inspect(name))] for service, name in SERVICES.items()}
        write(running, json.dumps(note).encode())
        done[0].unlink()
    restore()
    return {'rolledBack': True}


def main(args):
    require(args in [['check'], ['rollback']] or len(args) == 2 and args[0] == 'apply' and re.fullmatch('[0-9a-f]{8}', args[1]), 'Usage: switch.py check | apply <code> | rollback')
    with ExitStack() as stack:
        for name in LOCKS:
            require(not Path(name).is_symlink(), 'Unsafe lock')
            lock = stack.enter_context(open(name, 'a+'))
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                print(json.dumps({'status': 'publication_busy'}), file=sys.stderr)
                sys.exit(75)
        return check() if args[0] == 'check' else rollback() if args[0] == 'rollback' else apply(args[1])


def interrupted(number, _frame):
    raise InterruptedError('Interrupted by signal ' + str(number))


if __name__ == '__main__':
    for item in SIGNALS:
        signal.signal(item, interrupted)
    try:
        print(json.dumps(main(sys.argv[1:]), ensure_ascii=False, indent=1))
    except RuntimeError as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
