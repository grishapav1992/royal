#!/usr/bin/env python3
"""Remove the retired TRON Nile testnet data: two schemas, their logins, folders, images, networks.

`check` only reads. `apply` drops data under all three publication locks (exit 75 when busy).
`images` removes image tags and empty networks afterwards, without force.
The schema royal_nile_play and the two folders mounted by the game stay: the host
release guard and the game container still require them.
"""
import fcntl
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time

STATE = Path('/opt/royal-finance-state/nile-retired')
LOCKS = ('/opt/royal-releases/themed-publish.lock', '/opt/royal/.client-presentation-deploy.lock',
         '/opt/royal-game-modules-state/module.lock')
DB = 'royal-finance-sim-finance-db-1'
SCHEMAS = ('royal_tron_reader', 'royal_nile_deposits')
ROLES = ('royal_tron_reader_app', 'royal_nile_deposits_app', 'royal_nile_views_app', 'royal_nile_reconcile_app')
DIRS = tuple(Path('/opt') / name for name in (
    'royal-tron-reader-data', 'royal-tron-reader-config', 'royal-nile-test-data', 'royal-nile-test-config',
    'royal-nile-account-bindings', 'royal-nile-account-input', 'royal-nile-play-config', 'royal-nile-play-data'))
SECRETS = tuple(Path('/opt/royal-postgres-secrets') / name for name in (
    'tron-reader-password', 'nile-deposits-password', 'nile-views-password', 'nile-reconcile-password'))
KEPT = (Path('/opt/royal-nile-account-views'), Path('/opt/royal-nile-play-sockets'),
        Path('/opt/royal-postgres-secrets/nile-play-password'))
NETWORKS = ('royal-nile-reconcile_rpc', 'royal-tron-reader_tron_rpc')
IMAGE = re.compile(r'royal-(?:nile-[a-z-]+|tron-reader):[A-Za-z0-9_.-]+')
# The full database dump, encrypted and authenticated on the owner's computer, holds these exact blocks.
ARCHIVE = 'finance-20261219T170120Z-cf89b1d2.dump'
EXPECTED = {'tron_blocks': '916568:72507230', 'nile_blocks': '915801:72507230', 'transfers': '467208', 'credits': '3'}

S = ','.join("'" + s + "'" for s in SCHEMAS)
R = ','.join("'" + r + "'" for r in ROLES)


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def run(*args, data=None, timeout=300):
    result = subprocess.run(args, input=data, capture_output=True, text=True, timeout=timeout)
    require(result.returncode == 0, ' '.join(args[:3]) + ' failed: ' + result.stderr.strip()[-600:])
    return result.stdout.strip()


def sql(text, write=False):
    options = '-c lock_timeout=5s -c statement_timeout=240s' + ('' if write else ' -c default_transaction_read_only=on')
    return run('docker', 'exec', '-i', '-e', 'PGOPTIONS=' + options, DB, 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1',
               '-U', 'finance_schema_owner', '-d', 'royal_finance_sim', data=text)


OTHERS = ("SELECT md5(string_agg(x,',' ORDER BY x)) FROM ("
          "SELECT n.nspname||'.'||c.relname||c.relkind::text AS x FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace "
          "WHERE n.nspname NOT IN (" + S + ") AND n.nspname !~ '^(pg_|information_schema)' UNION ALL "
          "SELECT n.nspname||'.'||p.oid::text FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace "
          "WHERE n.nspname NOT IN (" + S + ") AND n.nspname !~ '^(pg_|information_schema)' UNION ALL "
          "SELECT n.nspname||'.'||k.conname||k.oid::text FROM pg_constraint k JOIN pg_namespace n ON n.oid=k.connamespace "
          "WHERE n.nspname NOT IN (" + S + ") AND n.nspname !~ '^(pg_|information_schema)' UNION ALL "
          "SELECT 'trigger.'||t.oid::text FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace "
          "WHERE n.nspname NOT IN (" + S + ") AND n.nspname !~ '^(pg_|information_schema)') o")
OWNED = ("SELECT (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_roles r ON r.oid=c.relowner "
         "WHERE r.rolname IN (" + R + ") AND n.nspname NOT IN (" + S + ") AND n.nspname !~ '^pg_toast') + "
         "(SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_roles r ON r.oid=p.proowner "
         "WHERE r.rolname IN (" + R + ") AND n.nspname NOT IN (" + S + ")) + "
         "(SELECT count(*) FROM pg_namespace n JOIN pg_roles r ON r.oid=n.nspowner WHERE r.rolname IN (" + R + ") AND n.nspname NOT IN (" + S + "))")


def containers():
    ids = run('docker', 'ps', '-aq').split()
    return json.loads(run('docker', 'inspect', *ids))


def public():
    return [(c['Name'], c['Id'], c['State']['StartedAt'], c['Image']) for c in containers() if c['State']['Running']]


def check():
    run('curl', '-fsS', '--max-time', '15', 'https://royal-park.top/healthz')
    live = containers()
    require(not [c['Name'] for c in live if re.match(r'royal-(nile|tron)', c['Config']['Image'])], 'A container uses a Nile image')
    mounts = [m.get('Source', '') for c in live for m in c['Mounts']]
    for path in DIRS + SECRETS:
        require(path.exists() and not path.is_symlink() and path.resolve() == path, f'Unexpected path: {path}')
        require(not any(m == str(path) or m.startswith(str(path) + '/') for m in mounts), f'Mounted path: {path}')
        require(not any(line.split()[4].startswith(str(path)) for line in open('/proc/self/mountinfo')), f'Mount point: {path}')
    for path in KEPT:
        require(path.exists(), f'Missing retained path: {path}')
    facts = {
        'tron_blocks': sql("SELECT count(*)||':'||max(height) FROM royal_tron_reader.blocks"),
        'nile_blocks': sql("SELECT count(*)||':'||max(height) FROM royal_nile_deposits.blocks"),
        'transfers': sql('SELECT count(*) FROM royal_tron_reader.transfers'),
        'credits': sql('SELECT count(*) FROM royal_nile_deposits.credits')}
    require(facts == EXPECTED, f'Nile data differs from the archived data: {facts}')
    require(sql("SELECT count(*) FROM pg_stat_activity WHERE usename IN (" + R + ")") == '0', 'A Nile login is connected')
    require(sql(OWNED) == '0', 'A Nile login owns objects outside its schemas')
    return {'facts': facts, 'other_objects': sql(OTHERS), 'nile_play_accounts': sql('SELECT count(*) FROM royal_nile_play.accounts'),
            'database_bytes': int(sql('SELECT pg_database_size(current_database())')),
            'free_bytes': shutil.disk_usage('/').free}


def dropping():
    return ("BEGIN; CREATE TEMP TABLE before_drop AS " + OTHERS.replace(' FROM (', ' AS h FROM (', 1) + "; "
            + ''.join('DROP SCHEMA ' + s + ' CASCADE; ' for s in SCHEMAS)
            + "DO $$ BEGIN IF (" + OWNED + ") <> 0 THEN RAISE EXCEPTION 'owned objects remain'; END IF; "
            "IF (SELECT h FROM before_drop) IS DISTINCT FROM (" + OTHERS + ") THEN RAISE EXCEPTION 'other objects changed'; END IF; END $$; "
            + 'DROP OWNED BY ' + ','.join(ROLES) + '; ' + ''.join('DROP ROLE ' + r + '; ' for r in ROLES)
            + "DO $$ BEGIN IF (SELECT h FROM before_drop) IS DISTINCT FROM (" + OTHERS + ") THEN RAISE EXCEPTION 'other objects changed'; END IF; END $$; ")


def locked():
    held = []
    for name in LOCKS:
        handle = open(name, 'a')
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print(json.dumps({'ok': False, 'busy': name}))
            sys.exit(75)
        held.append(handle)
    return held


def quiet():
    state = run('systemctl', 'show', 'royal-finance-backup.service', '-p', 'ActiveState', '--value')
    require(state in ('inactive', 'failed'), 'The hourly database copy is running')


def main(mode):
    if mode == 'check':
        facts = check()
        sql(dropping() + 'ROLLBACK;', write=True)  # Rehearse the exact transaction, then undo it.
        print(json.dumps({'ok': True, 'rehearsed': True, **facts}))
    elif mode == 'apply':
        locks = locked()
        quiet()
        before, services = check(), public()
        sql(dropping() + 'COMMIT;', write=True)
        sql('CHECKPOINT;', write=True)
        result = {'operation': 'nile-data-removed', 'at_epoch': time.time(), 'archive': ARCHIVE, 'before': before,
                  'schemas': SCHEMAS, 'roles': ROLES, 'folders': [str(d) for d in DIRS], 'secrets': [str(s) for s in SECRETS]}
        STATE.mkdir(mode=0o700, exist_ok=True)
        (STATE / 'data-removed.json').write_text(json.dumps(result, indent=1) + '\n')
        for path in SECRETS:
            path.unlink()
        for path in DIRS:
            shutil.rmtree(path)
        require(public() == services, 'A running container changed')
        require(sql(OTHERS) == before['other_objects'], 'Other database objects changed')
        result['after'] = {'database_bytes': int(sql('SELECT pg_database_size(current_database())')),
                           'free_bytes': shutil.disk_usage('/').free,
                           'schemas': sql("SELECT string_agg(nspname,',' ORDER BY nspname) FROM pg_namespace WHERE nspname LIKE 'royal%'"),
                           'nile_play_accounts': sql('SELECT count(*) FROM royal_nile_play.accounts')}
        (STATE / 'data-removed.json').write_text(json.dumps(result, indent=1) + '\n')
        print(json.dumps(result, indent=1))
        del locks
    elif mode == 'images':
        used = {c['Image'] for c in containers()}
        free = shutil.disk_usage('/').free
        rows = [line.split('\t') for line in run('docker', 'image', 'ls', '--no-trunc', '--format', '{{.Repository}}:{{.Tag}}\t{{.ID}}').splitlines()]
        tags = sorted(tag for tag, image in rows if IMAGE.fullmatch(tag) and image not in used)
        removed, failed = [], []
        for tag in tags:
            done = subprocess.run(['docker', 'image', 'rm', tag], capture_output=True, text=True, timeout=300)
            (failed if done.returncode else removed).append(tag if not done.returncode else [tag, done.stderr.strip()[-200:]])
        gone = [n for n in NETWORKS if subprocess.run(['docker', 'network', 'rm', n], capture_output=True).returncode == 0]
        print(json.dumps({'removed': len(removed), 'failed': failed, 'networks': gone, 'free_before': free,
                          'free_after': shutil.disk_usage('/').free}, indent=1))
    else:
        raise SystemExit('Use check, apply or images')


if __name__ == '__main__':
    main(sys.argv[1] if len(sys.argv) == 2 else '')
