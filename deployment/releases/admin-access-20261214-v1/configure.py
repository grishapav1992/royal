"""Add one finance administrator to the running game and payments services.

Only FINANCE_ADMIN_ACCOUNT_IDS changes. Values of other settings are compared, never printed.
Usage: configure.py check|apply <account UUID>
"""
from contextlib import ExitStack
from pathlib import Path
import fcntl
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time

NAME = 'admin-access-20261214-v1'
KEY = 'FINANCE_ADMIN_ACCOUNT_IDS'
LIVE = Path('/opt/royal')
BACKUP = Path('/opt/royal-backups') / NAME
LOCKS = ['/opt/royal-releases/themed-publish.lock', '/opt/royal/.client-presentation-deploy.lock',
         '/opt/royal-game-modules-state/module.lock']
LINE = '      ' + KEY + ': ${' + KEY + ':-}\n'
# The same line already stands after these lines in the repository copies.
ANCHORS = {'compose.yaml': '      PUBLIC_ORIGIN: ${PUBLIC_ORIGIN:?Set PUBLIC_ORIGIN to the HTTPS address}',
           'compose.payments.yaml': '      PGAPPNAME: royal-payments'}
SERVICES = {'payments': 'royal-payments-1', 'game': 'royal-game-1'}
ACTIVE = """const fs=require('node:fs');const {Client}=require('/app/node_modules/pg');const env=process.env;
const s=n=>env[n+'_FILE']?fs.readFileSync(env[n+'_FILE'],'utf8').trim():env[n];const url=s('DATABASE_URL');
const c=new Client(Object.assign(url?{connectionString:url}:{host:env.PGHOST,port:Number(env.PGPORT||5432),database:env.PGDATABASE,user:env.PGUSER,password:s('PGPASSWORD')},
{statement_timeout:5000,ssl:env.PGSSLMODE==='verify-full'?{rejectUnauthorized:true,...(env.PGSSLROOTCERT?{ca:fs.readFileSync(env.PGSSLROOTCERT,'utf8')}:{})}:false}));
(async()=>{await c.connect();await c.query('BEGIN READ ONLY');const r=await c.query("SELECT (SELECT count(*) FROM royal_game.combat_matches WHERE state='active')+(SELECT count(*) FROM royal_game.virtual_pvp_holds WHERE state='held') AS active,(SELECT count(*) FROM royal_game.accounts WHERE id=$1) AS account",[process.argv[2]]);
console.log(JSON.stringify(r.rows[0]));await c.end();})().catch(()=>process.exit(1));"""


def require(value, message):
    if not value:
        raise RuntimeError(message)


def run(args, **kwargs):
    return subprocess.run(args, check=True, text=True, capture_output=True, cwd=LIVE, **kwargs).stdout


def inspect(name):
    return json.loads(run(['docker', 'inspect', name]))[0]


def environment(row):
    values = dict(item.split('=', 1) for item in row['Config']['Env'])
    return values


def shape(row):
    host = row['HostConfig']
    return {'image': row['Image'], 'mounts': sorted((m['Type'], m['Source'], m['Destination'], m['RW']) for m in row['Mounts']),
            'networks': sorted(row['NetworkSettings']['Networks']), 'ports': host['PortBindings'], 'user': row['Config']['User'],
            'limits': [host['Memory'], host['NanoCpus'], host['CpuShares'], host['ReadonlyRootfs'], host['CapDrop'], host['SecurityOpt']],
            'restart': host['RestartPolicy'], 'command': [row['Config']['Cmd'], row['Config']['Entrypoint']]}


def files_of(row):
    names = row['Config']['Labels']['com.docker.compose.project.config_files'].split(',')
    require(all(Path(n).parent == LIVE and Path(n).name.startswith('compose') for n in names), 'Unexpected Compose files')
    return names


def rendered(files, envfile, replace):
    args = ['docker', 'compose', '--project-directory', str(LIVE), '--env-file', str(envfile)]
    for name in files:
        args += ['-f', str(replace.get(Path(name).name, name))]
    return json.loads(run(args + ['config', '--format', 'json']))


def container_environment(config, service, row):
    image = json.loads(run(['docker', 'image', 'inspect', row['Image']]))[0]
    values = dict(v.split('=', 1) for v in image['Config']['Env'])
    for key, value in (config['services'][service].get('environment') or {}).items():
        if value is None:
            values.pop(key, None)
        else:
            values[key] = str(value)
    return values


def swap(source, target):
    info = target.stat()
    os.chown(source, info.st_uid, info.st_gid)
    os.chmod(source, info.st_mode & 0o777)
    os.replace(source, target)


def recreate(service, files):
    args = ['docker', 'compose', '--env-file', str(LIVE / '.env')]
    for name in files:
        args += ['-f', name]
    run(args + ['up', '-d', '--no-deps', '--no-build', '--pull', 'never', '--force-recreate', service])
    deadline = time.monotonic() + 180
    while time.monotonic() < deadline:
        state = inspect(SERVICES[service])['State']
        if state.get('Health', {}).get('Status') == 'healthy':
            return
        time.sleep(2)
    raise RuntimeError('Service did not become healthy: ' + service)


def main(mode, account):
    before = {service: inspect(name) for service, name in SERVICES.items()}
    others = {row: inspect(row)['Id'] for row in run(['docker', 'ps', '--format', '{{.Names}}']).split() if row not in SERVICES.values()}
    state = json.loads(run(['docker', 'exec', '-i', SERVICES['game'], 'node', '-', account], input=ACTIVE))
    require(int(state['account']) == 1, 'Account does not exist')
    require(all(row['State']['Health']['Status'] == 'healthy' for row in before.values()), 'Service is not healthy')
    files = {service: files_of(row) for service, row in before.items()}
    temporary = Path(tempfile.mkdtemp(prefix='.' + NAME + '-', dir=LIVE))
    changed = [service for service in SERVICES]
    try:
        replace = {}
        for name, anchor in ANCHORS.items():
            text = (LIVE / name).read_text()
            require(KEY not in text and text.count(anchor + '\n') == 1, 'Unexpected Compose file: ' + name)
            (temporary / name).write_text(text.replace(anchor + '\n', anchor + '\n' + LINE))
            replace[name] = temporary / name
        rows = (LIVE / '.env').read_text().splitlines()
        found = [row.split('=', 1)[1].strip() for row in rows if row.startswith(KEY + '=')]
        require(len(found) <= 1, 'Duplicate administrator setting')
        ids = [value for value in (found[0].split(',') if found else []) if value]
        previous = len(ids)
        if account not in ids:
            ids.append(account)
        envfile = temporary / 'env'
        descriptor = os.open(envfile, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(descriptor, 'w') as output:
            output.write('\n'.join([row for row in rows if not row.startswith(KEY + '=')] + [KEY + '=' + ','.join(ids)]) + '\n')
        for service, row in before.items():
            now, planned = rendered(files[service], LIVE / '.env', {}), rendered(files[service], envfile, replace)
            running = environment(row)
            require(KEY not in running, 'Administrator setting is already active: ' + service)
            require(container_environment(now, service, row) == running, 'Running settings differ from the files: ' + service)
            value = container_environment(planned, service, row)
            require(value.pop(KEY, None) == ','.join(ids) and value == running, 'Other settings would change: ' + service)
            image = planned['services'][service].get('image') or 'royal-game'
            require(json.loads(run(['docker', 'image', 'inspect', image]))[0]['Id'] == row['Image'], 'Image tag moved: ' + service)
            for config in [now, planned]:
                for item in config['services'].values():
                    (item.get('environment') or {}).pop(KEY, None)
            require(now == planned, 'Other Compose settings would change: ' + service)
        report = {'mode': mode, 'services': changed, 'administratorsBefore': previous, 'administratorsAfter': len(ids),
                  'activeMatches': int(state['active']), 'onlyAdministratorSettingChanges': True}
        if mode == 'check':
            print(json.dumps(report))
            return
        require(int(state['active']) == 0, 'Paid matches are active; retry later')
        BACKUP.mkdir(mode=0o700)
        for name in ['.env', *ANCHORS]:
            shutil.copy2(LIVE / name, BACKUP / name)
            os.chmod(BACKUP / name, 0o600)
        done = []
        try:
            for name in ANCHORS:
                swap(temporary / name, LIVE / name)
            swap(envfile, LIVE / '.env')
            for service in SERVICES:
                done.append(service)
                recreate(service, files[service])
                row = inspect(SERVICES[service])
                value = environment(row)
                require(value.pop(KEY, None) == ','.join(ids) and value == environment(before[service]), 'Settings differ after restart: ' + service)
                require(shape(row) == shape(before[service]), 'Container shape changed: ' + service)
        except BaseException:
            for name in ['.env', *ANCHORS]:
                shutil.copy2(BACKUP / name, temporary / ('restore-' + name))
                swap(temporary / ('restore-' + name), LIVE / name)
            for service in done:
                recreate(service, files[service])
            print(json.dumps({'applied': False, 'restored': True, 'services': done}), file=sys.stderr)
            raise
        require(all(inspect(name)['Id'] == identity for name, identity in others.items()), 'Another service restarted')
        print(json.dumps({**report, 'applied': True, 'otherServicesPreserved': len(others), 'backup': str(BACKUP)}))
    finally:
        shutil.rmtree(temporary)


if __name__ == '__main__':
    require(sys.argv[1] in ['check', 'apply'] and re.fullmatch(r'[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}', sys.argv[2]), 'Unexpected arguments')
    with ExitStack() as stack:
        for name in LOCKS:
            require(not Path(name).is_symlink(), 'Unsafe lock')
            lock = stack.enter_context(open(name, 'a+'))
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                print(json.dumps({'status': 'publication_busy'}), file=sys.stderr)
                sys.exit(75)
        main(sys.argv[1], sys.argv[2])
