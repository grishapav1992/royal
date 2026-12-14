"""Finish age-mira-talk-20261213-v1 after the installer stopped on Dns [] versus None.

Repeats every post-compose check of overlay-base.publish() and deploy.py settings(), treating only
HostConfig.Dns [] and None as equal, then performs the remaining steps: client dist sync,
after.json and published.json. Usage: check | complete.
"""
import fcntl, hashlib, json, os, shutil, subprocess, sys, time
from pathlib import Path

MODE = sys.argv[1]
assert MODE in ('check', 'complete')
NAME = 'age-mira-talk-20261213-v1'
ROOT = Path('/opt/royal-releases') / NAME
LIVE = Path('/opt/royal')
MODULES = Path('/opt/royal-game-modules')
LOCKS = ['/opt/royal-releases/themed-publish.lock', '/opt/royal/.client-presentation-deploy.lock',
         '/opt/royal-game-modules-state/module.lock']


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def sha(path):
    require(path.is_file() and not path.is_symlink(), 'Unsafe file: ' + str(path))
    return hashlib.sha256(path.read_bytes()).hexdigest()


def run(args):
    return subprocess.check_output(args, text=True).strip()


def inventory(root):
    return {str(p.relative_to(root)): sha(p) for p in sorted(root.rglob('*')) if p.is_file()}


def sources(state):
    return {n: d for n, d in state['source'].items() if not n.endswith(('.orig', '.bak'))}


handles = []
for name in LOCKS:
    handle = open(name, 'a')
    try:
        fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        print(json.dumps({'status': 'publication_busy', 'lock': name}))
        sys.exit(75)
    handles.append(handle)

failed = json.loads((ROOT / 'publication-failed.json').read_text())
require(failed['reason'] == 'Runtime settings changed: host' and failed['daemonOutcomeUnknown'] is False
        and failed['databaseRestored'] is False, 'Unexpected failure record')
for name in ['after.json', 'published.json', 'recovery-required.json']:
    require(not (ROOT / name).exists(), 'Unexpected existing record: ' + name)

M = json.loads((ROOT / 'install-manifest.json').read_text())
OLD = M['before']
CHANGES, DELTA, SERVER_DELTA = M['changed'], M['delta'], M['serverDelta']
built = json.loads((ROOT / 'build-result.json').read_text())
package = M['package']
game = json.loads((ROOT / 'scope.json').read_text())['game']
pointer = MODULES / game / 'active.json'
version = MODULES / game / 'versions' / package['version']
current_modules = {**OLD['moduleFiles'], **{str(version / f): d for f, d in package['files'].items()},
                   str(pointer): package['pointerSha256']}

require(inventory(ROOT / 'dist-delta') == DELTA, 'Client payload differs')
require(inventory(ROOT / 'source') == CHANGES, 'Source payload differs')

state = json.loads(run(['docker', 'inspect', 'royal-game-1']))[0]['State']
require(state.get('Health', {}).get('Status') == 'healthy', 'Game is not healthy')
health = json.loads(run(['docker', 'exec', 'royal-game-1', 'node', '-e',
    "fetch('http://127.0.0.1:2567/healthz').then(async r=>{if(!r.ok)process.exit(1);const d=await r.json();if(d.ok!==true)process.exit(1);console.log(JSON.stringify({ok:true}));}).catch(()=>process.exit(1))"]))
require(health.get('ok') is True, 'Game health endpoint failed')

after = json.loads(run(['python3', str(ROOT / 'snapshot.py')]))
require(after['container'] is not None, 'Game container disappeared')
require(after['configHashes'] == OLD['configHashes'], 'configHashes changed')
require(after['moduleFiles'] == current_modules, 'Module files differ from the reviewed install')
require(after['moduleHostContract'] == M['hostContractsSha256'], 'Host contract differs')
for key in ['mounts', 'runtimeHash', 'composeFiles']:
    require(after['container'][key] == OLD['container'][key], 'Runtime settings changed: ' + key)
old_host, new_host = OLD['container']['host'], after['container']['host']
host_diff = sorted(k for k in set(old_host) | set(new_host) if old_host.get(k) != new_host.get(k))
require(host_diff == ['Dns'] and old_host.get('Dns') in ([], None) and new_host.get('Dns') in ([], None),
        'Host settings differ beyond empty Dns: ' + ','.join(host_diff))
require({n: r for n, r in after['services'].items() if n != '/royal-game-1'}
        == {n: r for n, r in OLD['services'].items() if n != '/royal-game-1'}, 'Another persistent service changed')
if after['realMoneyFlags'] is not None:
    require(after['realMoneyFlags'] == OLD['realMoneyFlags'], 'Money runtime flags changed')
require(sources(after) == {**sources(OLD), **CHANGES}, 'Published source differs')
require(after['container']['image'] == built['image'] and after['program'] == built['program']
        and after['preparedProgram'] == built['program'] and after['preparedImage'] == built['image'],
        'Published runtime differs')

summary = {'mode': MODE, 'hostDiff': host_diff, 'dnsBefore': old_host.get('Dns'), 'dnsAfter': new_host.get('Dns'),
           'image': built['image'], 'sourceFiles': len(CHANGES), 'clientDeltaFiles': len(DELTA),
           'moduleVersion': package['version'],
           'liveDistMatchingBefore': sum(1 for n, d in DELTA.items() if (LIVE / 'dist' / n).is_file()
                                         and sha(LIVE / 'dist' / n) == d)}
if MODE == 'complete':
    shutil.copytree(ROOT / 'dist-delta', LIVE / 'dist', dirs_exist_ok=True)
    require(all(sha(LIVE / 'dist' / n) == d for n, d in DELTA.items()), 'Live client copy differs')
    (ROOT / 'after.json').write_text(json.dumps(after, indent=2) + '\n')
    result = {'published': True, 'preparedImage': built['image'], 'runningImage': after['container']['image'],
              'containerRestarted': True, 'sourceCommit': M['sourceCommit'], 'changedSources': len(CHANGES),
              'clientDeltaFiles': len(DELTA), 'configurationsAndMountsPreserved': True,
              'gameDataPreserved': True, 'backendDeltaFiles': len(SERVER_DELTA),
              'otherBackendProgramsAndModulesPreserved': True, 'oldAssetsPreserved': True,
              'otherPersistentServicesPreserved': len(after['services']) - 1,
              'manualCompletion': {'at': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
                                   'reason': 'Installer stopped after compose on HostConfig.Dns [] versus None '
                                             '(Docker 29 after the 12.12 reboot); every other post-compose check '
                                             'was repeated and passed before dist sync and these records.',
                                   'hostDiff': host_diff,
                                   'dnsBefore': old_host.get('Dns'), 'dnsAfter': new_host.get('Dns')}}
    (ROOT / 'published.json').write_text(json.dumps(result, indent=2) + '\n')
    summary['publishedSha256'] = sha(ROOT / 'published.json')
    summary['afterSha256'] = sha(ROOT / 'after.json')
print(json.dumps(summary))
