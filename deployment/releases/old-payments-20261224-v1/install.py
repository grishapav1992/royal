"""Guarded installation of the payment service without Telegram Stars, NOWPayments with real money and their settings. Never installs host or game outputs.

Usage: install.py snapshot|release|rollback
Exit code 75: another release or a paid match is in the way, nothing changed, repeat later.
rollback puts the program, the sources, the settings and the Caddy file of before the release back, also after a release that stopped halfway.
The settings of the removed providers are copied to a closed folder on this server and never printed. The own cashier keeps running as it was.
"""
import contextlib
import fcntl
import hashlib
import importlib.util
import json
import os
import re
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import tarfile
import time

NAME = 'old-payments-20261224-v1'
LIVE = Path('/opt/royal')
ROOT = Path(__file__).resolve().parent
BACKUP = Path('/opt/royal-backups') / NAME
MINIMUM = 5 * 1024**3
# The program of cashier-payments-20261223-v1, which runs now.
BASE_BUNDLE = '92be7e807d659fe6130b2a108c111e6be3efcf1365097ea639018164285a145b'
CADDY = 'deployment/Caddyfile'
PROVIDER = Path('/opt/royal-payment-secrets/provider.env')
# Compose reads this one for the whole project; its other lines are not touched.
ENVFILE = LIVE / '.env'
# The clean-up of old releases keeps everything under this name for ever (cleanup-release-history.py): it is the only copy of the old keys.
PRIVATE = 'private-config'
PROXY = ('        reverse_proxy payments:2570 {\n            header_up X-Forwarded-For {client_ip}\n'
         '            header_up X-Forwarded-Proto {scheme}\n            header_up X-Forwarded-Host {host}\n        }\n    }\n')
BLOCK = '    handle /api/crypto-wallet/ipn {\n'+PROXY+'    handle /api/telegram-stars/* {\n'+PROXY
# Read by nothing after this release. The keys of the Sandbox are in a file of the game server and have other names.
OLD_SETTINGS = re.compile(r'(?:NOWPAYMENTS_(?!SANDBOX_)|TELEGRAM_BOT_(?:TOKEN|USERNAME)$|TELEGRAM_WEBHOOK_SECRET$|TELEGRAM_STARS_|TRYBIT_)')
PROGRAM_ROOTS = ['/app/dist', '/app/dist-server', '/app/module-dist', '/app/node_modules',
                 '/app/package.json', '/app/package-lock.json']


class Busy(RuntimeError):
    pass


def require(value, message):
    if not value:
        raise RuntimeError(message)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def sha(path):
    require(not path.is_symlink(), 'Symlink rejected')
    return digest(path.read_bytes())


def run(args, **kwargs):
    return subprocess.check_output(args, cwd=LIVE, text=True, timeout=180, **kwargs).strip()


def read(path):
    require(not path.is_symlink(), 'Manifest symlink rejected')
    return json.loads(path.read_text())


def save(path, value):
    path.write_text(json.dumps(value, indent=2) + '\n')
    path.chmod(0o600)


def without_old(data):
    """A file of settings without the lines of the removed providers; every other byte stays."""
    return b''.join(line for line in data.splitlines(keepends=True) if not OLD_SETTINGS.match(line.decode().split('=', 1)[0].strip()))


def with_old(now, saved):
    """The settings of before the release. Lines that others changed since stay as they are now."""
    if now == without_old(saved) or now == saved:
        return saved
    require(without_old(now) == now, 'Old settings were written again')
    kept = [line for line in saved.splitlines() if OLD_SETTINGS.match(line.decode().split('=', 1)[0].strip())]
    return now.rstrip(b'\n')+b'\n'+b'\n'.join(kept)+b'\n'


def replace_settings(path, data):
    """In one step, with the owner and permissions of the file it replaces."""
    info, whole = path.stat(), path.with_name('.'+NAME+'.env')
    whole.unlink(missing_ok=True)
    with os.fdopen(os.open(whole, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'wb') as writer:
        writer.write(data)
        writer.flush()
        os.fsync(writer.fileno())
    os.chown(whole, info.st_uid, info.st_gid)
    whole.chmod(info.st_mode & 0o777)
    os.replace(whole, path)


def plain(value):
    # Docker writes an unset option as null, [] or {} depending on who created the container.
    if isinstance(value, dict):
        rows = {key: plain(item) for key, item in value.items()}
        return {key: item for key, item in rows.items() if item not in (None, [], {})}
    return [plain(item) for item in value] if isinstance(value, list) else value


def container_configuration(row):
    # Docker can return mount points in different orders for the same container.
    host = plain(row['HostConfig'])
    for key in ['Binds', 'Mounts']:
        if key in host:
            host[key] = sorted(host[key], key=lambda item: json.dumps(item, sort_keys=True))
    return {'config': row['Config'], 'host': host,
            'mounts': sorted(row['Mounts'], key=lambda item: item['Destination'])}


def overlaps_program(path):
    return any(path == root or path.startswith(root+'/') or root.startswith(path.rstrip('/')+'/')
               for root in PROGRAM_ROOTS)


def reusable_program(image, cached_image, mounts, changes):
    return image == cached_image and not any(overlaps_program(row['Destination']) for row in mounts) \
        and not any(overlaps_program(line[2:]) for line in changes)


def inspected_rows(requested, result, expected):
    rows = json.loads(result.stdout)
    require(isinstance(rows, list) and all(isinstance(row, dict) and row.get('Id') in requested for row in rows), 'Invalid Docker inspection')
    actual = {row['Id'] for row in rows}
    require(expected <= actual, 'A protected persistent service disappeared')
    require(result.returncode == 0 or bool(set(requested)-actual), 'Docker inspection failed')
    return rows


def inspect_services(same):
    ids = run(['docker', 'ps', '--no-trunc', '-q']).split()
    require(ids, 'No running services')
    expected = set()
    path = ROOT/'install-manifest.json'
    # Only a release needs the very containers of its snapshot; the game server may have been restarted before a rollback.
    if same and path.is_file():
        expected = {row['id'] for name, row in read(path)['before']['services'].items() if name != '/royal-payments-1'}
    result = subprocess.run(['docker', 'inspect', *ids], text=True, capture_output=True, timeout=180)
    # Scheduled one-shot readers may finish after listing. Persistent identities remain mandatory.
    return inspected_rows(ids, result, expected)


def program(name, row, node):
    candidates = []
    path = ROOT/'install-manifest.json'
    if path.is_file():
        before = read(path)['before']
        candidates.append((before['services']['/'+name]['image'], before['programs'][name]))
    path = ROOT/'build-runtime.json'
    if name == 'royal-payments-1' and path.is_file():
        built = read(path)
        candidates.append((built['image'], built['program']))
    for image, contents in candidates:
        if row['Image'] != image:
            continue
        changes = run(['docker', 'diff', name]).splitlines()
        if reusable_program(row['Image'], image, row['Mounts'], changes):
            # A previously hashed immutable image plus a clean overlay gives identical bytes.
            require(contents and all(len(value) == 64 for value in contents.values()), 'Incomplete image inventory')
            return contents
    return json.loads(run(['docker', 'exec', name, 'node', '-e', node]))


@contextlib.contextmanager
def locks():
    handles = []
    try:
        for name in ['/opt/royal-releases/themed-publish.lock', str(LIVE/'.client-presentation-deploy.lock'),
                     '/opt/royal-game-modules-state/module.lock']:
            path = Path(name)
            require(not path.is_symlink(), 'Lock symlink rejected')
            handle = path.open('a')
            handles.append(handle)
            try:
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise Busy('Another release holds a publication lock') from None
        yield
    finally:
        for handle in reversed(handles):
            handle.close()


def inventory(directory):
    result = {}
    for path in sorted(directory.rglob('*')):
        if path.is_file():
            require(not path.is_symlink(), 'Source symlink rejected')
            result[str(path.relative_to(directory))] = sha(path)
    return result


def snapshot(same=True):
    rows = inspect_services(same)
    services = {}
    containers = {}
    payment = None
    for row in rows:
        containers[row['Name'].lstrip('/')] = row
        if row['HostConfig']['RestartPolicy']['Name'] in ['always', 'unless-stopped', 'on-failure']:
            services[row['Name']] = {'id': row['Id'], 'image': row['Image'], 'startedAt': row['State']['StartedAt'],
                'configuration': digest(json.dumps(container_configuration(row), sort_keys=True).encode())}
        if row['Name'] == '/royal-payments-1':
            payment = row
    require(payment is not None and payment['State'].get('Health', {}).get('Status') == 'healthy', 'Payment service unhealthy')
    require(containers.get('royal-game-1', {}).get('State', {}).get('Health', {}).get('Status') == 'healthy', 'Game host unhealthy')
    env = dict(item.split('=', 1) for item in payment['Config']['Env'])
    require(all(env.get(key, 'false') == 'false' for key in ['NOWPAYMENTS_ENABLED', 'NOWPAYMENTS_GAMES_ENABLED', 'NOWPAYMENTS_WITHDRAWALS_ENABLED',
        'TELEGRAM_STARS_ENABLED', 'CHAIN_GATEWAY_MAINNET_PAYOUTS_ENABLED']), 'Real-money activation is outside this release')
    source, canonical = {}, {}
    for folder in ['server', 'src']:
        for name, value in inventory(LIVE/folder).items():
            key = folder + '/' + name
            source[key] = value
            canonical[key] = digest((LIVE/key).read_bytes().replace(b'\r\n', b'\n'))
    source[CADDY] = sha(LIVE/CADDY)
    settings = {str(p): sha(p) for p in [PROVIDER, *[LIVE/name for name in
        ['.env', 'compose.yaml', 'compose.override.yaml', 'compose.payments.yaml', 'compose.mira.yaml',
         'compose.nowpayments-sandbox.yaml', 'compose.cashier-test.yaml', '.env.nowpayments-sandbox', 'deployment/SERVER.md']]] if p.is_file()}
    for mount in payment['Mounts']:
        if mount['Destination'].startswith('/run/secrets/'):
            path = Path(mount['Source'])
            require(path.is_file(), 'Payment secret mount changed type')
            settings[str(path)] = sha(path)
    node = (ROOT/'runtime-inventory.cjs').read_text()
    programs = {name: program(name, containers[name], node)
                for name in ['royal-game-1', 'royal-payments-1']}
    versions = json.loads(run(['docker', 'exec', 'royal-payments-1', 'node', '-e',
        "const f=require('fs');console.log(JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(f.readFileSync('node_modules/.package-lock.json')).packages).map(([k,v])=>[k,v.version]))))"]))
    return {'source': source, 'sourceLF': canonical, 'caddy': (LIVE/CADDY).read_text(), 'settings': settings, 'services': services, 'programs': programs,
        'dependencies': versions, 'prepared': run(['docker', 'image', 'inspect', 'royal-payments:latest', '--format', '{{.Id}}']),
        'compose': payment['Config']['Labels']['com.docker.compose.project.config_files'].split(','),
        'paymentRuntime': {'Mounts': container_configuration(payment)['mounts'], 'HostConfig': container_configuration(payment)['host']},
        'paymentEnvironmentHash': digest(json.dumps(env, sort_keys=True).encode()),
        'paymentEnvironmentKept': digest(json.dumps({key: value for key, value in env.items() if not OLD_SETTINGS.match(key)}, sort_keys=True).encode()),
        'oldSettings': sorted(key for key in env if OLD_SETTINGS.match(key)),
        'paymentProcessHash': digest(json.dumps({key: payment['Config'].get(key) for key in
            ['User', 'WorkingDir', 'Entrypoint', 'Cmd', 'ExposedPorts', 'Healthcheck', 'Volumes']}, sort_keys=True).encode()),
        'moduleFiles': inventory(Path('/opt/royal-game-modules')),
        'hostContract': sha(Path('/opt/royal-game-modules-state/host.json'))}


def capacity():
    require(shutil.disk_usage(LIVE).free > MINIMUM + 128*1024**2, 'Insufficient server space')


def write_through(source, target):
    with source.open('rb') as reader, target.open('wb') as writer:
        shutil.copyfileobj(reader, writer)
        writer.flush()
        os.fsync(writer.fileno())
    target.chmod(0o644)


def copy_source(source, target):
    require(not source.is_symlink() and not target.is_symlink(), 'Copy symlink rejected')
    target.parent.mkdir(parents=True, exist_ok=True)
    # Replaced in one step: an interrupted copy leaves the old file, never half of the new one.
    whole = LIVE/('.'+NAME+'.copy')
    write_through(source, whole)
    if target.exists():
        os.chown(whole, target.stat().st_uid, target.stat().st_gid)
    os.replace(whole, target)


def copy_caddy(source):
    # The Caddy mount points to this inode, so it is written in place. Reload occurs only after a complete fsynced write.
    require(not source.is_symlink() and not (LIVE/CADDY).is_symlink(), 'Copy symlink rejected')
    write_through(source, LIVE/CADDY)


def healthy(gate):
    for _ in range(60):
        row = json.loads(gate.run(['docker', 'inspect', 'royal-payments-1']))[0]
        if row['State'].get('Health', {}).get('Status') == 'healthy':
            return row
        gate.check()
        time.sleep(1)
    raise RuntimeError('Payment service did not become healthy')


def backup_payments():
    path = BACKUP/'payments.dump'
    require(BACKUP.is_dir() and not BACKUP.is_symlink() and not path.exists(), 'Unexpected backup state')
    command = ['docker', 'exec', 'royal-finance-sim-finance-db-1', 'sh', '-ec',
        'export PGPASSWORD="$(cat /run/secrets/finance_admin_password)"; exec pg_dump -h 127.0.0.1 -U finance_schema_owner -d royal_finance_sim --format=custom --schema=royal_payments']
    process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    try:
        with path.open('xb') as output:
            path.chmod(0o600)
            total = 0
            while True:
                chunk = process.stdout.read(65536)
                if not chunk:
                    break
                total += len(chunk)
                require(total <= 64*1024**2, 'Payment backup budget exceeded')
                output.write(chunk)
            output.flush()
            os.fsync(output.fileno())
        require(process.wait(timeout=10) == 0 and total > 1000, 'Payment backup incomplete')
        with path.open('rb') as input_file:
            listing = subprocess.check_output(['docker', 'exec', '-i', 'royal-finance-sim-finance-db-1', 'pg_restore', '--list'], stdin=input_file, timeout=30)
        require(b'royal_payments' in listing, 'Payment backup is unreadable')
    finally:
        if process.poll() is None:
            process.kill()
            process.wait(timeout=10)


def verify_source_backup(old, touched):
    expected = {name: old['source'][name] for name in [*touched, CADDY] if name in old['source']}
    require(inventory(BACKUP/'source') == expected, 'Retained source backup differs')
    archived = {}
    with tarfile.open(BACKUP/'source.tgz', 'r:gz') as archive:
        for member in archive.getmembers():
            require(member.isdir() or member.isfile(), 'Source archive contains a link or special file')
            if member.isfile():
                require(member.name.startswith('source/'), 'Unexpected source archive path')
                archived[member.name[len('source/'):]] = digest(archive.extractfile(member).read())
    require(archived == expected, 'Retained source archive differs')
    for path in [PROVIDER, ENVFILE]:
        require(sha(BACKUP/PRIVATE/path.name) == old['settings'][str(path)], 'Retained settings differ')


def back_up_sources(old, touched, image):
    # Built aside and renamed, so an interrupted copy is never taken for a complete one.
    partial = BACKUP.with_name(NAME+'.partial')
    if partial.exists():
        shutil.rmtree(partial)
    partial.mkdir(mode=0o700)
    (partial/'source').mkdir()
    (partial/PRIVATE).mkdir(mode=0o700)
    for path in [PROVIDER, ENVFILE]:
        shutil.copy2(path, partial/PRIVATE/path.name)
        (partial/PRIVATE/path.name).chmod(0o600)
    for name in [*touched, CADDY]:
        path = LIVE/name
        if path.is_file():
            saved = partial/'source'/name
            saved.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(path, saved)
    with tarfile.open(partial/'source.tgz', 'w:gz') as output:
        output.add(partial/'source', arcname='source')
    run(['docker', 'tag', image, 'royal-payments:before-'+NAME])
    partial.rename(BACKUP)
    verify_source_backup(old, touched)


def financial_gate(reserve=MINIMUM):
    spec = importlib.util.spec_from_file_location('financial_gate', ROOT/'financial_gate.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    game_compose = json.loads(run(['docker', 'inspect', 'royal-game-1']))[0]['Config']['Labels']['com.docker.compose.project.config_files'].split(',')
    return module.FinancialGate(['docker', 'compose', *[v for name in game_compose for v in ['-f', name]],
        'run', '--rm', '--no-deps', '-T', '--entrypoint', 'node', 'game', '-e', (ROOT/'quiesce.cjs').read_text()],
        cwd=LIVE, log_path=ROOT/'financial-gate.log', min_free_bytes=reserve, disk_paths=(LIVE, ROOT, BACKUP))


def acquire(gate):
    # The gate waits three minutes for paid matches to end. It fails before anything of this release has changed.
    try:
        gate.acquire()
    except RuntimeError as error:
        raise Busy('Paid operations did not pause: '+str(error)) from error


def recreate(gate, files):
    gate.run(['docker', 'compose', *[v for name in files for v in ['-f', name]],
        'up', '-d', '--no-deps', '--force-recreate', '--no-build', 'payments'])
    healthy(gate)


def reload_caddy(gate):
    gate.run(['docker', 'exec', 'royal-caddy-1', 'caddy', 'reload', '--config', '/etc/caddy/Caddyfile', '--adapter', 'caddyfile'])


def reviewed():
    manifest = read(ROOT/'install-manifest.json')
    require(manifest['release'] == NAME and ROOT == Path('/opt/royal-releases')/NAME, 'Unexpected release path')
    require(set(manifest['helpers']) == {'install.py', 'scope.json', 'runtime-inventory.cjs', 'quiesce.cjs', 'financial_gate.py'}, 'Unexpected helper scope')
    for name, value in manifest['helpers'].items():
        require(sha(ROOT/name) == value, 'Installer helper changed')
    require(sha(ROOT/'Caddyfile') == manifest['caddy'], 'Caddy payload changed')
    return manifest


def rollback():
    """The program, the sources, the settings and the Caddy file of before the release. The database keeps what it accepted."""
    manifest = reviewed()
    old, changed, removed = manifest['before'], manifest['changed'], manifest['removed']
    require(BACKUP.is_dir(), 'Nothing of this release is installed')
    verify_source_backup(old, [*changed, *removed])
    old_image = old['services']['/royal-payments-1']['image']
    require(run(['docker', 'image', 'inspect', 'royal-payments:before-'+NAME, '--format', '{{.Id}}']) == old_image, 'Retained rollback image differs')
    ours = {old_image, *([read(ROOT/'build-runtime.json')['image']] if (ROOT/'build-runtime.json').is_file() else [])}
    require(run(['docker', 'image', 'inspect', 'royal-payments:latest', '--format', '{{.Id}}']) in ours, 'A later payment image is prepared')
    # An interrupted restart can leave no container at all.
    rows = json.loads(subprocess.run(['docker', 'inspect', 'royal-payments-1'], cwd=LIVE, text=True, capture_output=True, timeout=180).stdout or '[]')
    files = old['compose']
    for row in rows:
        # Settings that others added to the service since the release stay with it.
        files = row['Config']['Labels']['com.docker.compose.project.config_files'].split(',')
        require(row['Image'] in ours, 'A later payment program runs')
    now = {folder+'/'+name: value for folder in ['server', 'src'] for name, value in inventory(LIVE/folder).items()}
    # The Caddy file is written in place, so an interrupted write leaves the beginning of one of the two.
    caddy = (LIVE/CADDY).read_bytes()
    require(any(path.read_bytes().startswith(caddy) for path in [BACKUP/'source'/CADDY, ROOT/'Caddyfile']), 'A later Caddy configuration prevents the rollback')
    for name in {*now, *old['source']} - {CADDY}:
        allowed = [old['source'].get(name), *([changed[name]] if name in changed else []), *([None] if name in removed else [])]
        require(now.get(name) in allowed, 'Later sources prevent the rollback (roll the game server back first): '+name)
    settings = {path: with_old(path.read_bytes(), (BACKUP/PRIVATE/path.name).read_bytes()) for path in [PROVIDER, ENVFILE]}
    # Nothing big is written, and a full disk is no reason to stay on a broken program.
    gate = financial_gate(64*1024**2)
    try:
        acquire(gate)
        gate.run(['docker', 'tag', old_image, 'royal-payments:latest'])
        for path, data in settings.items():
            replace_settings(path, data)
        for name in [*changed, *removed]:
            gate.check()
            if name in old['source']:
                copy_source(BACKUP/'source'/name, LIVE/name)
            else:
                (LIVE/name).unlink(missing_ok=True)
        copy_caddy(BACKUP/'source'/CADDY)
        reload_caddy(gate)
        recreate(gate, files)
        gate.confirm()
        state = json.loads(gate.run(['python3', str(__file__), 'snapshot-restored']))
        for key in ['source', 'prepared', 'dependencies']:
            require(state[key] == old[key], 'Not as before the release: '+key)
        require(state['programs']['royal-payments-1'] == old['programs']['royal-payments-1'], 'Another payment program runs')
        gate.release()
    finally:
        gate.close()
    # A later attempt starts from a new snapshot; the financial copy stays with the old folder.
    stamp = str(time.time_ns())
    BACKUP.rename(BACKUP.with_name(NAME+'-rolled-back-'+stamp))
    for name in ['published.json', 'recovery-required.json']:
        if (ROOT/name).exists():
            (ROOT/name).rename(ROOT/(name+'.rolled-back-'+stamp))
    # Settings and games that others changed meanwhile are theirs: they are named, not undone.
    result = {'release': NAME, 'rolledBack': True, 'image': old_image, 'databaseChanged': False, 'at': time.time(),
        'settingsRestored': True, 'changedByOthers': [key for key in ['settings', 'moduleFiles', 'hostContract', 'paymentRuntime', 'paymentEnvironmentHash', 'paymentProcessHash', 'compose'] if state[key] != old[key]]}
    save(ROOT/'rolled-back.json', result)
    return result


def release():
    manifest = reviewed()
    old = manifest['before']
    require(not (ROOT/'published.json').exists(), 'Release already published')
    require(not (ROOT/'recovery-required.json').exists(), 'The last attempt stopped halfway: run "install.py rollback" first')
    github = read(ROOT/'installer-github.json')
    require(github['sourceCommit'] == manifest['sourceCommit'] and github['onOriginMain'] is True
            and github['projectionSha256'] == manifest['projectionSha256'], 'Unverified GitHub source')
    scope = read(ROOT/'scope.json')
    require(all(manifest[key] == scope[key] for key in ['changed', 'bases', 'removed']) and set(scope['bases']) == set(scope['changed'])
            and not set(scope['removed']) & set(scope['changed']), 'Unrelated source delta')
    require(set(inventory(ROOT/'source')) == set(scope['changed']), 'Unreviewed files in the source payload')
    require([name for name in manifest['externalImports'] if not name.startswith('node:')] == ['express', 'pg'], 'The program needs a package the image does not have')
    require(manifest['baseBundle'] == BASE_BUNDLE == old['programs']['royal-payments-1']['dist-server/payments.js'], 'Running payment program differs from the reviewed base')
    for name, value in manifest['changed'].items():
        require(sha(ROOT/'source'/name) == value, 'Source payload changed')
        base = manifest['bases'][name]
        require(name not in old['sourceLF'] if base is None else old['sourceLF'].get(name) == base, 'Live source differs from the reviewed base: '+name)
    for name, base in manifest['removed'].items():
        require(old['sourceLF'].get(name) == base, 'Live source differs from the reviewed base: '+name)
    touched = [*manifest['changed'], *manifest['removed']]
    binary = ROOT/'payments.js'
    require(sha(binary) == manifest['payments'], 'Payment bundle changed')
    require(snapshot() == old, 'Production changed since review')
    candidate_caddy = (ROOT/'Caddyfile').read_text()
    require(old['caddy'].count(BLOCK) == 1 and old['caddy'].replace(BLOCK, '') == candidate_caddy and (LIVE/CADDY).read_text() == old['caddy'], 'Caddy changes exceed the two removed routes')
    written = {line.split('=', 1)[0].strip() for line in PROVIDER.read_text().splitlines()}
    require(set(old['oldSettings']) <= written, 'An old setting reaches the service from elsewhere and would stay')
    capacity()
    old_image = old['services']['/royal-payments-1']['image']
    retained = BACKUP.exists()
    if retained:
        verify_source_backup(old, touched)
        require(run(['docker', 'image', 'inspect', 'royal-payments:before-'+NAME, '--format', '{{.Id}}']) == old_image, 'Retained rollback image differs')
    else:
        back_up_sources(old, touched, old_image)
    require(old['prepared'] == old_image, 'Prepared payment image differs from the running base')
    context = ROOT/'runtime-context'
    context.mkdir(exist_ok=True)
    shutil.copy2(binary, context/'payments.js')
    expected_program = {**old['programs']['royal-payments-1'], 'dist-server/payments.js': sha(binary)}
    expected_context = {'payments.js': sha(binary)}
    require({name: value for name, value in inventory(context).items() if name != 'Dockerfile'} == expected_context, 'Unreviewed files in the retained build context')
    cached = read(ROOT/'build-runtime.json') if (ROOT/'build-runtime.json').is_file() else None
    reuse = cached and cached['program'] == expected_program
    if reuse:
        run(['docker', 'tag', cached['image'], 'royal-payments:prepared-'+NAME])
        dockerfile = 'FROM royal-payments:prepared-'+NAME+'\n'
    else:
        dockerfile = 'FROM royal-payments:before-'+NAME+'\nCOPY --chown=1000:1000 payments.js /app/dist-server/payments.js\n'
    (context/'Dockerfile').write_text(dockerfile+'LABEL org.opencontainers.image.revision="'+manifest['sourceCommit']+'"\n')
    run(['docker', 'build', '--pull=false', '-t', 'royal-payments:'+NAME, str(context)])
    built = run(['docker', 'image', 'inspect', 'royal-payments:'+NAME, '--format', '{{.Id}}'])
    candidate_image = json.loads(run(['docker', 'image', 'inspect', built]))[0]
    require(candidate_image['Config'].get('Labels', {}).get('org.opencontainers.image.revision') == manifest['sourceCommit'], 'Candidate source label differs')
    node = (ROOT/'runtime-inventory.cjs').read_text()
    if reuse:
        images = json.loads(run(['docker', 'image', 'inspect', cached['image'], built]))
        require(images[0]['RootFS'] == images[1]['RootFS'], 'Reused candidate filesystem layers differ')
        for key in ['User', 'WorkingDir', 'Env', 'Entrypoint', 'Cmd', 'ExposedPorts', 'Healthcheck', 'Volumes']:
            require(images[0]['Config'].get(key) == images[1]['Config'].get(key), 'Reused candidate image configuration differs')
        actual = cached['program']
    else:
        actual = json.loads(run(['docker', 'run', '--rm', '--network=none', '--read-only', '--entrypoint', 'node', built, '-e', node]))
    require(actual == expected_program, 'Candidate changes exceed payments.js')
    save(ROOT/'build-runtime.json', {'image': built, 'program': actual})
    require(snapshot() == old, 'Production changed during image preparation')
    capacity()
    gate = financial_gate()
    mutated = False
    try:
        acquire(gate)
        require(json.loads(gate.run(['python3', str(__file__), 'snapshot-unlocked'])) == old, 'Production changed before installation')
        gate.run(['python3', '-c', "import subprocess,sys;subprocess.run(['docker','exec','-i','royal-caddy-1','caddy','validate','--config','/dev/stdin','--adapter','caddyfile'],input=open(sys.argv[1]).read(),text=True,check=True)", str(ROOT/'Caddyfile')])
        # Never restore a database during recovery. This is a private financial backup only.
        (BACKUP/'payments.dump').unlink(missing_ok=True)
        gate.run(['python3', str(__file__), 'backup-payments'], timeout=90)
        gate.confirm()
        mutated = True
        for name in manifest['changed']:
            gate.check()
            copy_source(ROOT/'source'/name, LIVE/name)
        for name in manifest['removed']:
            (LIVE/name).unlink()
        for path in [PROVIDER, ENVFILE]:
            replace_settings(path, without_old(path.read_bytes()))
        gate.run(['docker', 'tag', built, 'royal-payments:latest'])
        recreate(gate, old['compose'])
        copy_caddy(ROOT/'Caddyfile')
        reload_caddy(gate)
        gate.confirm()
        after = json.loads(gate.run(['python3', str(__file__), 'snapshot-unlocked']))
        require(after['programs']['royal-game-1'] == old['programs']['royal-game-1'], 'Game runtime changed')
        require(after['programs']['royal-payments-1'] == expected_program, 'Payment runtime differs')
        require({n: v for n, v in after['services'].items() if n != '/royal-payments-1'} ==
                {n: v for n, v in old['services'].items() if n != '/royal-payments-1'}, 'Another persistent service changed')
        require(after['source'] == {**{name: value for name, value in old['source'].items() if name not in manifest['removed']}, **manifest['changed'], CADDY: sha(ROOT/'Caddyfile')}, 'Unrelated source changed')
        cleaned = {str(path): digest(without_old((BACKUP/PRIVATE/path.name).read_bytes())) for path in [PROVIDER, ENVFILE]}
        require(after['settings'] == {**old['settings'], **cleaned}, 'Protected settings changed')
        require(after['oldSettings'] == [] and after['paymentEnvironmentHash'] == old['paymentEnvironmentKept'], 'Settings of the service differ')
        require(after['caddy'] == candidate_caddy, 'Caddy configuration differs')
        for key in ['moduleFiles', 'hostContract', 'paymentRuntime', 'paymentProcessHash', 'compose']:
            require(after[key] == old[key], 'Protected state changed: '+key)
        require(after['dependencies'] == old['dependencies'], 'Dependency versions changed')
        require(after['services']['/royal-payments-1']['image'] == built, 'Running payment image differs')
        gate.release()
        result = {'release': NAME, 'sourceCommit': manifest['sourceCommit'], 'image': built,
            'published': True, 'changedSources': sorted(manifest['changed']), 'removedSources': sorted(manifest['removed']),
            'removedSettings': old['oldSettings'], 'gameAndOtherServicesPreserved': True,
            'runtimeFilesVerified': {name: len(files) for name, files in after['programs'].items()},
            'retainedSourceBackupVerified': retained, 'candidateFilesystemReused': bool(reuse),
            'sourceBackupBytes': (BACKUP/'source.tgz').stat().st_size, 'sourceBackupSha256': sha(BACKUP/'source.tgz'),
            'paymentBackupBytes': (BACKUP/'payments.dump').stat().st_size, 'paymentBackupSha256': sha(BACKUP/'payments.dump'),
            'freeBytesAfter': shutil.disk_usage(LIVE).free, 'at': time.time()}
        save(ROOT/'published.json', result)
        return result
    except BaseException:
        # Before the first change there is nothing to recover: the same package can be started again.
        if mutated:
            save(ROOT/'recovery-required.json', {'mutated': True, 'at': time.time(),
                'instruction': 'Run "install.py rollback". Never restore the database over accepted payments.'})
        raise
    finally:
        gate.close()


OPERATIONS = {'snapshot': lambda: snapshot(False), 'release': lambda: release(), 'rollback': lambda: rollback(),
              # Started by a release or a rollback that holds the locks.
              'snapshot-unlocked': lambda: snapshot(), 'snapshot-restored': lambda: snapshot(False), 'backup-payments': lambda: backup_payments()}


if __name__ == '__main__':
    def interrupted(number, _frame):
        raise InterruptedError('Payment publication interrupted: '+str(number))
    for number in [signal.SIGTERM, signal.SIGINT, signal.SIGHUP]:
        signal.signal(number, interrupted)
    require(len(sys.argv) == 2 and sys.argv[1] in OPERATIONS, 'Unexpected operation')
    if sys.argv[1] in ['snapshot-unlocked', 'snapshot-restored', 'backup-payments']:
        print(json.dumps(OPERATIONS[sys.argv[1]]()))
    else:
        try:
            with locks():
                print(json.dumps(OPERATIONS[sys.argv[1]]()))
        except Busy as error:
            print(json.dumps({'status': 'publication_busy', 'changed': False, 'error': str(error)}), file=sys.stderr)
            sys.exit(75)
