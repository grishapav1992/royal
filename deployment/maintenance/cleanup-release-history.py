#!/usr/bin/env python3
"""Keep the healthy Royal release and its immediate rollback, without touching live data."""
import argparse
import fcntl
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import tarfile
import time

LIVE = Path('/opt/royal')
RELEASES = Path('/opt/royal-releases')
BACKUPS = Path('/opt/royal-backups')
ROOTS = (RELEASES, BACKUPS)
RETENTION = Path('/opt/royal-dev-app-retention')
MODULES = Path('/opt/royal-game-modules')
MODULE_STATE = Path('/opt/royal-game-modules-state')
IMAGE_LEDGER = Path('/opt/royal-maintenance/known-release-images.json')
HISTORY_LEDGER = Path('/opt/royal-maintenance/known-release-history.json')
PRESERVED_COMMITS = Path('/opt/royal-maintenance/preserved-commits.json')
PERIODIC = {'/royal-nile-account-views-once', '/royal-nile-reconcile-once'}


def require(value, message):
    if not value:
        raise RuntimeError(message)


def run(args, timeout=180):
    return subprocess.check_output(args, text=True, timeout=timeout).strip()


def sha(path):
    digest = hashlib.sha256()
    with Path(path).open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(block)
    return digest.hexdigest()


def read(path):
    return json.loads(Path(path).read_text())


def write(path, value):
    path = Path(path)
    temporary = path.with_name(path.name + '.next')
    with temporary.open('w') as stream:
        json.dump(value, stream, indent=2)
        stream.write('\n')
        os.fchmod(stream.fileno(), 0o600)
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(temporary, path)


def docker_object(kind, identity):
    if kind == 'image':
        value = native_retention().image_metadata(identity)
        require(value is not None, 'Exact image is missing: ' + identity)
        return value
    return json.loads(run(['docker', kind, 'inspect', identity]))[0]


def allocated(path):
    return int(run(['du', '-sk', str(path)]).split()[0]) * 1024


def tree_identity(path, shared_files=None, capture_shared=False, hash_cache=None):
    path = Path(path)
    shared_files = {} if shared_files is None else shared_files
    hash_cache = {} if hash_cache is None else hash_cache
    rows = []
    def visit(item):
        s = item.lstat()
        name = str(item.relative_to(path))
        if name in shared_files or capture_shared and stat.S_ISREG(s.st_mode) and s.st_nlink > 1:
            require(stat.S_ISREG(s.st_mode), 'Shared history file changed type')
            key = (s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns)
            if key not in hash_cache: hash_cache[key] = sha(item)
            digest = hash_cache[key]
            if capture_shared: shared_files[name] = digest
            # Unlinking a reviewed sibling changes this inode's ctime even when
            # its bytes are unchanged. Content hashes still detect real edits.
            change_identity = ['shared-sha256', digest]
        else:
            change_identity = s.st_ctime_ns
        rows.append([name, s.st_dev, s.st_ino, s.st_mode,
                     s.st_size, s.st_mtime_ns, change_identity])
        if stat.S_ISDIR(s.st_mode):
            require(not os.path.ismount(item), 'Mounted directory in deletion scope: ' + str(item))
            for child in sorted(item.iterdir()):
                visit(child)
    visit(path)
    return hashlib.sha256(json.dumps(rows, separators=(',', ':')).encode()).hexdigest()


def deletion_candidates(keep, roots=ROOTS, protected=()):
    keep = {Path(path) for path in keep}
    protected = {Path(path) for path in protected}
    result = []
    hash_cache = {}
    def visit(path):
        if path in keep or path in protected or path.name.endswith('.lock'): return
        if any(child.is_relative_to(path) for child in protected):
            require(path.is_dir() and not path.is_symlink(), 'Protected backup parent changed')
            for child in sorted(path.iterdir()): visit(child)
            return
        require(time.time() - path.lstat().st_mtime > 600, 'Recent history entry may be in use: ' + str(path))
        shared_files = {}
        identity = tree_identity(path, shared_files, capture_shared=True, hash_cache=hash_cache)
        result.append({'path': str(path), 'identity': identity, 'sharedFiles': shared_files, 'allocatedBytes': allocated(path)})
    for root in roots:
        require(root.is_dir() and not root.is_symlink(), 'Unsafe history root')
        for path in sorted(root.iterdir()):
            require(path.parent == root, 'Deletion escaped history root')
            visit(path)
    return result


def remove_entry(row, keep, roots=ROOTS):
    path = Path(row['path'])
    require(any(path.is_relative_to(root) and path != root for root in roots)
            and not any(path == Path(p) or path.is_relative_to(p) for p in keep), 'Deletion escaped approved scope')
    require(tree_identity(path, row.get('sharedFiles')) == row['identity'], 'History entry changed after review: ' + str(path))
    if path.is_symlink() or not path.is_dir():
        path.unlink()
    else:
        shutil.rmtree(path)


def validate_selection(rows, keep, roots=ROOTS):
    require(len({row['path'] for row in rows}) == len(rows), 'Duplicate history entry')
    for row in rows:
        path = Path(row['path'])
        require(any(path.is_relative_to(root) and path != root for root in roots)
                and not any(path == Path(p) or path.is_relative_to(p) for p in keep), 'Deletion escaped approved scope')
        require(tree_identity(path, row.get('sharedFiles')) == row['identity'], 'History entry changed since review: ' + str(path))


def configuration():
    return {name: sha(LIVE / name) for name in
            ['.env', 'compose.yaml', 'compose.override.yaml', 'compose.payments.yaml', 'compose.mira.yaml']}


def modules():
    return {str(path.relative_to(MODULES)): sha(path) for path in sorted(MODULES.rglob('*'))
            if path.is_file() and not path.is_symlink()}


def service_identity(container):
    return {'id': container['Id'], 'image': container['Image'], 'started': container['State']['StartedAt'],
            'mounts': sorted(container['Mounts'], key=lambda mount: mount['Destination']),
            **({'profileSha256': native_retention().runtime_fingerprint(container)} if 'Config' in container else {})}


def persistent_services():
    data = native_retention().container_inspections()
    return {c['Name']: service_identity(c) for c in data if c['Name'] not in PERIODIC and c['State']['Status'] == 'running'
            and (c['HostConfig'].get('RestartPolicy', {}).get('Name', 'no') not in ['', 'no']
                 or ((c['Config'].get('Labels') or {}).get('com.docker.compose.project')
                     and (c['Config'].get('Labels') or {}).get('com.docker.compose.oneoff', '').lower() != 'true'))}


def validate_rollback_identity(current, image, before):
    require(image['Id'] != current['Image'] and image['Id'] == before['preparedImage']
            and before['preparedProgram'] == before['program'], 'Rollback image is missing or ambiguous')


def rollback_source_inventory(archive_path, before, changed):
    with tarfile.open(archive_path) as archive:
        members = archive.getmembers()
        require(all(m.isfile() and not Path(m.name).is_absolute() and '..' not in Path(m.name).parts for m in members), 'Unexpected special source archive member')
        recovered = {m.name: hashlib.sha256(archive.extractfile(m).read()).hexdigest() for m in members}
    scoped = {name: digest for name, digest in before.items() if name in changed}
    require(len(recovered) == len(members) and recovered in [before, scoped], 'Rollback archive is incomplete')
    return recovered


def healthy():
    container = docker_object('container', 'royal-game-1')
    require(container['State']['Status'] == 'running'
            and container['State'].get('Health', {}).get('Status') == 'healthy', 'Game is not healthy')
    result = json.loads(run(['docker', 'exec', 'royal-game-1', 'node', '-e',
        "fetch('http://127.0.0.1:2567/healthz').then(async r=>{if(!r.ok)process.exit(1);const v=await r.json();if(v.ok!==true)process.exit(1);console.log(JSON.stringify({ok:true}));}).catch(()=>process.exit(1))"]))
    require(result == {'ok': True}, 'Health endpoint failed')
    return container


def native_retention():
    spec = importlib.util.spec_from_file_location('royal_retention', Path(__file__).with_name('retention-runtime.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def select_current_release(image, source_commit, root=None):
    matches = []
    for path in (root or RELEASES).glob('*/install-manifest.json'):
        try:
            manifest = read(path); built = read(path.parent/'build-result.json'); published = read(path.parent/'published.json')
        except (OSError, ValueError): continue
        if (manifest.get('release') == path.parent.name and manifest.get('sourceCommit') == source_commit
                and built.get('sourceCommit',manifest['sourceCommit']) == source_commit and built.get('image') == image
                and published.get('sourceCommit',manifest['sourceCommit']) == source_commit and published.get('published') is True
                and published.get('runningImage',published.get('image')) == image
                and isinstance(manifest.get('before',{}).get('source'),dict) and built.get('program')):
            matches.append(path.parent.name)
    require(len(matches)==1,'Running image needs one complete host release proof; found '+str(len(matches)))
    return matches[0]


def shared_client_source_proof(name, digest):
    if name != 'src/ui/slotKit/SlotCascadeBoard.ts': return None
    for path in RELEASES.glob('*/operator.json'):
        try:
            operator=read(path); published=read(path.parent/'published.json'); receipt=read(path.parent/'release-github.json')
            manifest=read(path.parent/'release-manifest.json'); modules=published.get('modules',[])
            if not (published.get('published') is True and operator.get('source')=={name:digest}
                    and operator.get('sourceCommit')==published.get('sourceCommit')==receipt.get('sourceCommit')==manifest.get('sourceCommit')
                    and re.fullmatch('[a-f0-9]{40}',str(receipt.get('remoteMain','')))
                    and sha(path.parent/'release-github.json')==operator.get('receiptSha256')
                    and sha(path.parent/'release-manifest.json')==operator.get('releaseManifestSha256')
                    and manifest.get('scope')=='modules' and manifest.get('build',{}).get('passed') is True
                    and manifest.get('moduleProjection',{}).get('inputs',{}).get(name)==digest
                    and isinstance(modules,list) and modules): continue
            expected={row['gameId']:row['version'] for row in manifest['packages']}
            if len(expected)!=len(modules) or set(expected)!=set(operator.get('packages',{})): continue
            seen=set()
            for module in modules:
                game=module['gameId']; require(re.fullmatch('[a-z0-9-]+',game),'Unsafe module identity')
                if game in seen or module.get('verified') is not True or expected.get(game)!=module.get('version'): break
                seen.add(game); active=MODULES/game/'active.json'; pointer=read(active); row=operator['packages'][game]
                prefix='module-dist/'+game+'/versions/'+module['version']+'/'
                if (sha(active)!=row.get('pointerSha256') or pointer['manifest'].split('/')[4]!=module['version']
                        or manifest['files'].get('module-dist/'+game+'/active.json')!=sha(active)
                        or manifest['files'].get(prefix+'manifest.json')!=pointer.get('sha256')): break
            else:
                if seen==set(expected): return [path,path.parent/'published.json',path.parent/'release-github.json',path.parent/'release-manifest.json']
        except (OSError,ValueError,KeyError,IndexError,TypeError): continue
    return None



def game_owns_source(game, name):
    parts = Path(name).parts
    if (len(parts) < 3 or parts[0] != 'games' or Path(name).is_absolute()
            or '..' in parts): return False
    package = LIVE/'games'/parts[1]/'package.json'
    return package.is_file() and not package.is_symlink() and read(package).get('gameId') == game


def scoped_module_successor(game, version, pointer_sha, manifest_sha, source, shared, visited=None):
    """Verify archived handoffs from a module set to later scoped publications."""
    if not all(re.fullmatch('[a-f0-9]{64}',str(value)) for value in [pointer_sha,manifest_sha]): return None
    visited = set() if visited is None else set(visited)
    if pointer_sha in visited or len(visited) >= 16: return None
    visited.add(pointer_sha)
    active = MODULES/game/'active.json'
    if sha(active) == pointer_sha:
        pointer = read(active)
        if (pointer.get('manifest') != '/game-modules/'+game+'/versions/'+version+'/manifest.json'
                or pointer.get('sha256') != manifest_sha
                or sha(MODULES/game/'versions'/version/'manifest.json') != manifest_sha
                or any(not (LIVE/n).is_file() or (LIVE/n).is_symlink() or sha(LIVE/n) != h for n,h in source.items())): return None
        return {'source':source, 'paths':[]}
    for path in RELEASES.glob('*/operator.json'):
        try:
            operator = read(path); published = read(path.parent/'published.json')
            receipt = read(path.parent/'release-github.json'); manifest = read(path.parent/'release-manifest.json')
            module = published.get('module', {}); changed = operator.get('source', {})
            if not (published.get('published') is True and module.get('verified') is True
                    and module.get('published') is True and module.get('gameId') == game
                    and module.get('beforeSha256') == pointer_sha
                    and operator.get('sourceCommit') == published.get('sourceCommit') == receipt.get('sourceCommit') == manifest.get('sourceCommit')
                    and re.fullmatch('[a-f0-9]{40}',str(receipt.get('remoteMain','')))
                    and receipt.get('manifestSha256') == sha(path.parent/'release-manifest.json')
                    and manifest.get('scope') == 'modules' and manifest.get('build',{}).get('passed') is True
                    and isinstance(changed,dict) and 1 <= len(changed) <= 64
                    and all(game_owns_source(game,n) and re.fullmatch('[a-f0-9]{64}',str(h)) for n,h in changed.items())): continue
            packages = manifest.get('packages', [])
            if (len(packages) != 1 or packages[0].get('gameId') != game
                    or packages[0].get('version') != module.get('version')): continue
            inputs = manifest.get('moduleProjection',{}).get('inputs',{})
            if (any(inputs.get(n) != h for n,h in changed.items())
                    or any(inputs.get(n) != changed.get(n,h) for n,h in source.items())
                    or any(inputs.get(n) != h for n,h in shared.items())): continue
            next_version = module['version']
            if not re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+-[a-zA-Z0-9.-]+',str(next_version)): continue
            next_pointer = operator.get('pointerSha256')
            prefix = 'module-dist/'+game+'/versions/'+next_version+'/'
            next_manifest = manifest.get('files',{}).get(prefix+'manifest.json')
            if (module.get('activeSha256') != next_pointer
                    or manifest.get('files',{}).get('module-dist/'+game+'/active.json') != next_pointer
                    or not re.fullmatch('[a-f0-9]{64}',str(next_manifest))): continue
            immutable = MODULES/game/'versions'/next_version/'manifest.json'
            if immutable.exists() and (immutable.is_symlink() or sha(immutable) != next_manifest): continue
            backup = published.get('backup',{}); archive = BACKUPS/path.parent.name/'source.tgz'
            if (not archive.is_file() or any(p.is_symlink() for p in [archive,*archive.parents])
                    or backup.get('sourceArchive') != str(archive) or sha(archive) != backup.get('sha256')): continue
            with tarfile.open(archive,'r:gz') as saved:
                def member(name):
                    row = saved.getmember(name)
                    require(row.isfile() and row.size <= 4*1024**2,'Unsafe scoped source archive member')
                    return saved.extractfile(row).read()
                prior_pointer = member('active.json'); prior_manifest = member('prior-manifest.json')
                previous = json.loads(prior_pointer)
                if (hashlib.sha256(prior_pointer).hexdigest() != pointer_sha
                        or hashlib.sha256(prior_manifest).hexdigest() != manifest_sha
                        or previous.get('manifest') != '/game-modules/'+game+'/versions/'+version+'/manifest.json'
                        or previous.get('sha256') != manifest_sha
                        or any(hashlib.sha256(member(n)).hexdigest() != h for n,h in source.items() if n in changed)): continue
            successor = scoped_module_successor(game,next_version,next_pointer,next_manifest,{**source,**changed},shared,visited)
            if successor is not None:
                return {'source':successor['source'],'paths':[path,path.parent/'published.json',path.parent/'release-github.json',
                        path.parent/'release-manifest.json',archive,*successor['paths']]}
        except (OSError,ValueError,KeyError,IndexError,TypeError,tarfile.TarError): continue
    return None


# A scoped module set may list every compiled source of its games, also the unchanged ones; each one stays bound
# to the projection input and to the live bytes.
MODULE_SET_SOURCE_LIMIT = 512


def module_set_source_proof(name, digest):
    """Bind a scoped multi-package source update to its exact current pointers."""
    if not (name.startswith('games/') or name.startswith('src/ui/')): return None
    for path in RELEASES.glob('*/operator.json'):
        try:
            operator=read(path); published=read(path.parent/'published.json')
            receipt=read(path.parent/'release-github.json'); manifest=read(path.parent/'release-manifest.json')
            modules=published.get('modules',[]); source=operator.get('source',{})
            if not isinstance(source,dict): continue
            inputs=manifest.get('moduleProjection',{}).get('inputs',{})
            if not (published.get('published') is True and isinstance(modules,list) and 1 < len(modules) <= 64
                    and source.get(name)==digest and 1 <= len(source) <= MODULE_SET_SOURCE_LIMIT
                    and all(not Path(n).is_absolute() and '..' not in Path(n).parts and (n.startswith('src/ui/') or n.startswith('games/') and n.split('/')[1] in manifest.get('modules',[]))
                            and inputs.get(n)==h for n,h in source.items())
                    and manifest.get('scope')=='modules' and manifest.get('build',{}).get('passed') is True
                    and operator.get('sourceCommit')==published.get('sourceCommit')==receipt.get('sourceCommit')==manifest.get('sourceCommit')
                    and re.fullmatch('[a-f0-9]{40}',str(receipt.get('remoteMain','')))
                    and sha(path.parent/'release-github.json')==operator.get('receiptSha256')
                    and sha(path.parent/'release-manifest.json')==operator.get('releaseManifestSha256')): continue
            expected={row['gameId']:row['version'] for row in manifest['packages']}
            if len(expected)!=len(modules) or set(expected)!=set(operator.get('packages',{})): continue
            effective = dict(source); successors = []
            seen=set()
            for module in modules:
                game=module['gameId']; require(re.fullmatch('[a-z0-9-]+',game),'Unsafe module identity')
                if game in seen or module.get('verified') is not True or expected.get(game)!=module.get('version'): break
                seen.add(game); active=MODULES/game/'active.json'; pointer=read(active); row=operator['packages'][game]
                prefix='module-dist/'+game+'/versions/'+module['version']+'/'
                expected_pointer = row.get('pointerSha256'); expected_manifest = manifest['files'].get(prefix+'manifest.json')
                if manifest['files'].get('module-dist/'+game+'/active.json') != expected_pointer: break
                if sha(active) != expected_pointer:
                    owned = {n:h for n,h in source.items() if game_owns_source(game,n)}
                    used = manifest.get('moduleProjection',{}).get('modules',{}).get(game,{}).get('sourceFiles',{})
                    shared = {n:h for n,h in source.items() if n.startswith('src/ui/') and n in used}
                    successor = scoped_module_successor(game,module['version'],expected_pointer,expected_manifest,owned,shared)
                    if successor is None: break
                    effective.update(successor['source']);successors.extend(successor['paths'])
                elif (pointer['manifest'].split('/')[4]!=module['version']
                        or expected_manifest!=pointer.get('sha256')
                        or sha(MODULES/game/'versions'/module['version']/'manifest.json')!=pointer.get('sha256')): break
            else:
                if seen!=set(expected): continue
                if any(not (LIVE/n).is_file() or (LIVE/n).is_symlink() or sha(LIVE/n)!=h for n,h in effective.items()): continue
                backup=published.get('backup',{}); archive=BACKUPS/path.parent.name/'source.tgz'
                if (not archive.is_file() or any(p.is_symlink() for p in [archive,*archive.parents])
                        or backup.get('sourceArchive')!=str(archive) or sha(archive)!=backup.get('sha256')): continue
                proof_path=path.parent/'program-proof.json'; proof=read(proof_path)
                if (sha(proof_path)!=operator.get('programProofSha256') or proof.get('sourceCommit')!=manifest['sourceCommit']
                        or set(proof.get('games',{}))!=set(expected)): continue
                if any(row.get('passed') is not True
                        or row.get('afterManifest')!=manifest['files']['module-dist/'+game+'/versions/'+expected[game]+'/manifest.json']
                        or sha(archive.parent/game/'manifest.json')!=row.get('beforeManifest') for game,row in proof['games'].items()): continue
                return [path,path.parent/'published.json',path.parent/'release-github.json',path.parent/'release-manifest.json',proof_path,*successors,
                        *sorted(p for p in archive.parent.rglob('*') if p.is_file() and not p.is_symlink())]
        except (OSError,ValueError,KeyError,IndexError,TypeError): continue
    return None


def module_source_proof(name, digest):
    multiple = module_set_source_proof(name,digest)
    if multiple: return multiple
    if name == 'src/ui/slotKit/SlotCascadeBoard.ts': return shared_client_source_proof(name,digest)
    if not name.startswith('games/'): return None
    for path in RELEASES.glob('*/operator.json'):
        try:
            operator = read(path); published = read(path.parent/'published.json'); module = published.get('module', {})
            receipt = read(path.parent/'release-github.json')
            if not (published.get('published') is True and module.get('verified') is True
                    and operator.get('source', {}).get(name) == digest
                    and operator.get('sourceCommit') == published.get('sourceCommit') == receipt.get('sourceCommit')
                    and re.fullmatch('[a-f0-9]{40}', str(receipt.get('remoteMain','')))): continue
            game = module['gameId']; require(re.fullmatch('[a-z0-9-]+',game), 'Unsafe module identity')
            active = MODULES/game/'active.json'; pointer = read(active)
            package = read(LIVE/'games'/name.split('/')[1]/'package.json')
            if (sha(active) == operator.get('pointerSha256') and pointer['manifest'].split('/')[4] == module['version']
                    and package.get('gameId') == game):
                return [path, path.parent/'published.json', path.parent/'release-github.json']
        except (OSError, ValueError, KeyError, IndexError): continue
    return None


def module_restore_source_proof(name, actual, expected, host_commit, host_receipt):
    """Bind a module return to a retained package, applied on top of the current host release.

    The restore must start from exactly this host release's live sources, record every restored or removed
    source of one game, point at the retained package it names, keep its source backup and carry the host
    release's source commit, whose GitHub receipt the caller has verified. actual is None for a removed file.
    """
    if not name.startswith('games/'): return None
    if not (host_receipt.get('sourceCommit') == host_commit and re.fullmatch('[a-f0-9]{40}', str(host_receipt.get('remoteMain','')))): return None
    for path in RELEASES.glob('*/operator.json'):
        try:
            folder = path.parent; operator = read(path); published = read(folder/'published.json'); module = published.get('module', {})
            restored, removed, live_before = operator.get('restored'), operator.get('removed'), operator.get('liveBefore')
            if not (isinstance(restored, dict) and isinstance(removed, dict) and isinstance(live_before, dict)): continue
            names = set(restored) | set(removed)
            if not (names and not set(restored) & set(removed) and set(live_before) == names and len(names) <= 64): continue
            slug = name.split('/')[1]
            if not (name in names and all(n.startswith('games/'+slug+'/') and '..' not in Path(n).parts and not Path(n).is_absolute() for n in names)): continue
            if (actual is None) != (name in removed) or (actual is not None and restored.get(name) != actual): continue
            version = operator.get('version')
            if not (published.get('published') is True and module.get('published') is True and module.get('verified') is True
                    and module.get('operation') == 'rollback' and module.get('version') == version == published.get('restoredVersion')
                    and operator.get('release') == published.get('release') == folder.name
                    and operator.get('sourceCommit') == published.get('sourceCommit') == published.get('baseCommit') == host_commit
                    and re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+-[a-f0-9]{12}', str(version))): continue
            if sha(folder/'publish.py') != operator.get('wrapperSha256') or sha(folder/'before.json') != operator.get('beforeSha256'): continue
            restore_before = read(folder/'before.json')
            if restore_before.get('sourceCommit') != host_commit: continue
            # The return started from the live sources this host release expects and they all changed as recorded.
            if any(live_before[n] != expected.get(n) or restore_before['source'].get(n) != expected.get(n) for n in names): continue
            if any(removed[n] != expected.get(n) for n in removed): continue
            if any((LIVE/n).exists() or (LIVE/n).is_symlink() for n in removed): continue
            if any(not (LIVE/n).is_file() or (LIVE/n).is_symlink() or sha(LIVE/n) != h for n, h in restored.items()): continue
            game = module['gameId']; require(re.fullmatch('[a-z0-9-]+', game), 'Unsafe module identity')
            active = MODULES/game/'active.json'; pointer = read(active)
            target = MODULES/game/'versions'/version/'manifest.json'
            if not (sha(active) == operator.get('pointerAfterSha256') == module.get('activeSha256')
                    and pointer.get('manifest') == '/game-modules/'+game+'/versions/'+version+'/manifest.json'
                    and target.is_file() and not target.is_symlink()
                    and sha(target) == operator.get('manifestSha256') == pointer.get('sha256')
                    and read(LIVE/'games'/slug/'package.json').get('gameId') == game): continue
            backup = published.get('backup', {}); archive = BACKUPS/folder.name/'source.tgz'
            if (not archive.is_file() or any(p.is_symlink() for p in [archive, *archive.parents])
                    or backup.get('sourceArchive') != str(archive) or sha(archive) != backup.get('sha256')): continue
            return [path, folder/'published.json', folder/'before.json', folder/'publish.py', archive]
        except (OSError, ValueError, KeyError, IndexError, TypeError): continue
    return None


def payment_release(folder, game_image):
    """The verified evidence of one guarded release of the payment service, or an error.

    Its installer changes the program and the sources of the payment service only. The release must come from a
    commit on origin/main, start while the current host release was running, keep its installer and hold the
    replaced sources in its backup, so that its own rollback stays possible.
    """
    names = ['install-manifest.json', 'published.json', 'installer-github.json', 'build-runtime.json']
    manifest, published, receipt, built = [read(folder/name) for name in names]
    changed, before, helpers, commit = manifest['changed'], manifest['before'], manifest['helpers'], str(manifest['sourceCommit'])
    require(manifest['release'] == published['release'] == folder.name and published['published'] is True, 'Payment release is not published')
    require(re.fullmatch('[a-f0-9]{40}', commit) and commit == published['sourceCommit'] == receipt['sourceCommit']
            and receipt['onOriginMain'] is True and re.fullmatch('[a-f0-9]{40}', str(receipt['originMain']))
            and re.fullmatch('[a-f0-9]{64}', str(manifest['projectionSha256']))
            and receipt['projectionSha256'] == manifest['projectionSha256'], 'Payment GitHub receipt differs')
    require(1 <= len(changed) <= MODULE_SET_SOURCE_LIMIT and sorted(changed) == published['changedSources']
            and all(n.startswith(('server/', 'src/')) and '..' not in Path(n).parts and re.fullmatch('[a-f0-9]{64}', str(h))
                    for n, h in changed.items()), 'Payment release leaves the application sources')
    require(built['image'] == published['image'] != before['services']['/royal-payments-1']['image']
            and built['program']['dist-server/payments.js'] == manifest['payments'] == sha(folder/'payments.js'), 'Payment program differs')
    require(before['services']['/royal-game-1']['image'] == game_image, 'Payment release belongs to another host release')
    require('install.py' in helpers and all(re.fullmatch('[a-zA-Z0-9_-]+[.][a-z]+', n) and sha(folder/n) == h
                                            for n, h in helpers.items()), 'Payment installer changed')
    backup = BACKUPS/folder.name; archive = backup/'source.tgz'
    require(archive.is_file() and not any(p.is_symlink() for p in [archive, *archive.parents])
            and sha(archive) == published['sourceBackupSha256'], 'Payment source backup differs')
    with tarfile.open(archive, 'r:gz') as saved:
        members = saved.getmembers()
        require(all(m.isdir() or m.isfile() for m in members), 'Unexpected special payment source backup member')
        archived = {m.name: hashlib.sha256(saved.extractfile(m).read()).hexdigest() for m in members if m.isfile()}
    replaced = {n: before['source'][n] for n in changed if n in before['source']}
    require(archived == {'source/'+n: h for n, h in replaced.items()}, 'Payment source backup is incomplete')
    kept = [backup/'source'/n for n in replaced]
    require(all(not p.is_symlink() and sha(p) == h for p, h in zip(kept, replaced.values())), 'Payment rollback sources changed')
    return {'changed': changed, 'before': before['source'], 'image': before['services']['/royal-payments-1']['image'], 'commit': commit,
            'paths': [*[folder/n for n in [*names, 'payments.js', *helpers]], archive, *kept]}


def payment_source_proof(name, digest, expected, game_image):
    """Bind a source to the running payment service, through its releases since the current host release.

    The newest release must be the one that runs, with all its sources live. From it the releases are followed back,
    each by the payment image it replaced, until the source is what the host release expects. A gap in that chain,
    another host release or any changed evidence fails closed.
    """
    if not name.startswith(('server/', 'src/')): return None
    folders = {}
    for path in RELEASES.glob('*/installer-github.json'):
        try: folders.setdefault(read(path.parent/'published.json')['image'], []).append(path.parent)
        except (OSError, ValueError, KeyError, TypeError): continue
    try:
        running = docker_object('container', 'royal-payments-1')
        if not (running['State']['Status'] == 'running' and running['State'].get('Health', {}).get('Status') == 'healthy'): return None
        image, wanted, paths = running['Image'], digest, []
        for step in range(16):
            if len(folders.get(image, [])) != 1: return None
            row = payment_release(folders[image][0], game_image); changed = row['changed']
            if step == 0 and ((running['Config'].get('Labels') or {}).get('org.opencontainers.image.revision') != row['commit']
                    or any(not (LIVE/n).is_file() or (LIVE/n).is_symlink() or sha(LIVE/n) != h for n, h in changed.items())): return None
            if changed.get(name, row['before'].get(name)) != wanted: return None
            paths += row['paths']
            if name in changed:
                wanted = row['before'].get(name)
                if wanted == expected.get(name): return paths
            image = row['image']
    except (OSError, ValueError, KeyError, IndexError, TypeError, AttributeError, RuntimeError, tarfile.TarError, subprocess.SubprocessError): return None
    return None


def recovery(release):
    root, backup = RELEASES / release, BACKUPS / release
    require(root.is_dir() and backup.is_dir() and not root.is_symlink() and not backup.is_symlink(), 'Recovery paths missing')
    manifest, built, published = [read(root / name) for name in
                                ['install-manifest.json', 'build-result.json', 'published.json']]
    before = manifest['before']
    current = healthy()
    require(manifest['release'] == release and published.get('published') is True, 'Release is not published')
    require(current['Image'] == built['image'] == published['runningImage'], 'A different release is running')
    current_metadata = docker_object('image', current['Image'])
    require('royal-game:latest' in current_metadata['RepoTags'], 'Prepared image differs')
    require(current_metadata['Config']['Labels']['org.opencontainers.image.revision'] == manifest['sourceCommit'], 'Running source revision differs')
    receipt = read(root/'release-github.json')
    require(receipt.get('sourceCommit') == manifest['sourceCommit'] and re.fullmatch('[a-f0-9]{40}',str(receipt.get('remoteMain',''))), 'GitHub source receipt is missing')
    if manifest.get('receiptSha256'): require(sha(root/'release-github.json') == manifest['receiptSha256'],'GitHub receipt changed')
    require(sha(root / 'deploy.py') == manifest['helperSha256']
            and sha(root / 'snapshot.py') == manifest['snapshotSha256'], 'Recovery helpers changed')
    require(sha(backup / 'source.tgz') == built['sourceBackupSha256'], 'Rollback source archive checksum differs')
    recovered = rollback_source_inventory(backup / 'source.tgz', before['source'], manifest['changed'])
    require(sha(backup / 'index.html') == before['program']['dist/index.html'], 'Rollback client index differs')
    expected = {**before['source'], **manifest['changed']}
    independent = set()
    for name, digest in expected.items():
        file = LIVE/name
        if not file.exists() and not file.is_symlink():
            proof = module_restore_source_proof(name, None, expected, manifest['sourceCommit'], receipt)
            require(proof is not None, 'Live source missing: '+name)
            independent.update(proof); continue
        require(file.is_file() and not file.is_symlink(), 'Live source missing: '+name)
        actual = sha(file)
        if actual != digest:
            proof = (module_source_proof(name,actual) or module_restore_source_proof(name, actual, expected, manifest['sourceCommit'], receipt)
                     or payment_source_proof(name, actual, expected, current['Image']))
            require(proof is not None, 'Live source differs without a verified current module publication: '+name)
            independent.update(proof)
    image = docker_object('image', before['preparedImage'])
    validate_rollback_identity(current, image, before)
    # Validate every rollback program byte in a transient container without network or mounts.
    node = "const f=require('fs'),p=require('path'),c=require('crypto'),o={};function walk(d){if(!f.existsSync(d))return;for(const n of f.readdirSync(d).sort()){const x=p.join(d,n),s=f.lstatSync(x);if(s.isSymbolicLink())throw Error('symlink');if(s.isDirectory())walk(x);else if(s.isFile())o[p.relative('/app',x)]=c.createHash('sha256').update(f.readFileSync(x)).digest('hex');}}walk('/app/dist');walk('/app/dist-server');walk('/app/module-dist');for(const n of ['package.json','package-lock.json'])o[n]=c.createHash('sha256').update(f.readFileSync('/app/'+n)).digest('hex');console.log(JSON.stringify(o))"
    support = {}
    for field in ['helpers','support']:
        for name,digest in manifest.get(field,{}).items():
            require(name not in support or support[name]==digest,'Ambiguous recovery helper')
            support[name]=digest
    inventory = root / 'runtime-inventory.cjs'
    if inventory.exists():
        require(sha(inventory) == support.get('runtime-inventory.cjs'), 'Runtime inventory helper differs')
        node = inventory.read_text()
    require(before['preparedProgram'] == before['program'], 'Rollback program bytes differ')
    rollback_proof = native_retention().verify_image_program(image['Id'], node, before['preparedProgram'])
    current_program = json.loads(run(['docker', 'exec', 'royal-game-1', 'node', '-e', node]))
    require(current_program == built['program'], 'Running program differs from its verified release')
    for name, digest in support.items():
        require(sha(root / name) == digest, 'Recovery helper changed: ' + name)
    proof_paths = [root / name for name in ['install-manifest.json', 'build-result.json', 'published.json', 'deploy.py', 'snapshot.py']]
    proof_paths += [backup / 'source.tgz', backup / 'index.html']
    proof_paths += list(independent)
    proof_paths += [p for p in root.rglob('*') if p.is_file() and not p.is_symlink() and p.suffix != '.log' and '__pycache__' not in p.parts]
    proofs = [{'path': str(path), 'sha256': sha(path)} for path in sorted(set(proof_paths))]
    old_policy = read(RETENTION / 'policy.json')
    containers = native_retention().container_rows()
    periodic = {row['name']: {'image': row['image'], 'runtimeFingerprint': row['runtimeFingerprint']} for row in containers if row['name'] in PERIODIC}
    policy = {**old_policy, 'environment': 'production', 'schema': 1,
              'authorization': 'User requested automatic cleanup retaining the current application and one verified rollback on 2026-10-31.',
              'periodicContainerFingerprints': periodic,
              'adoptedAt': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
              'managedDirectories': [str(root), str(backup)],
              'workingVersions': [
                  {'image': current['Image'], 'release': release, 'protectedDirectories': [str(root), str(backup)], 'requiredFiles': proofs},
                  {'image': image['Id'], 'release': 'rollback-before-' + release,
                   'protectedDirectories': [str(root), str(backup)], 'requiredFiles': proofs}]}
    # Current periodic jobs may rotate while cleanup runs. Every image deletion
    # still checks references from all containers immediately before removal.
    return {'release': release, 'sourceCommit': manifest['sourceCommit'], 'currentImage': current['Image'],
            'rollbackImage': image['Id'], 'keep': [str(root), str(backup)], 'proofs': proofs,
            'sourceFiles': len(recovered), 'rollbackProgramFiles': len(before['preparedProgram']),
            'rollbackImageProof': rollback_proof,
            'independentModuleProofs': sorted(str(p) for p in independent),
            'programHashCommand': node,
            'configuration': configuration(), 'services': persistent_services(), 'modules': modules(),
            'moduleHostContract': sha(MODULE_STATE / 'host.json'), 'oldPolicySha256': sha(RETENTION / 'policy.json'),
            'policy': policy}


def image_candidates(protected):
    # Exact IDs from release evidence avoid the slow global image index and never
    # discover an unrelated image merely because it is old or untagged.
    ids = set()
    if IMAGE_LEDGER.exists():
        ledger = read(IMAGE_LEDGER)
        require(ledger.get('format') == 1 and isinstance(ledger.get('images'),list)
                and all(re.fullmatch(r'sha256:[a-f0-9]{64}',str(x)) for x in ledger['images']), 'Invalid image evidence ledger')
        ids.update(ledger['images'])
    def collect(value):
        if isinstance(value, dict):
            for key, child in value.items():
                if key in {'image', 'runningImage', 'preparedImage', 'gameImage'} and isinstance(child, str) and re.fullmatch(r'sha256:[a-f0-9]{64}', child): ids.add(child)
                elif isinstance(child, (dict, list)): collect(child)
        elif isinstance(value, list):
            for child in value: collect(child)
    for path in RELEASES.glob('*/*.json'):
        if path.name in {'install-manifest.json', 'build-result.json', 'published.json', 'before.json'}:
            try: collect(read(path))
            except (OSError, ValueError): continue
    # Persist evidence before retiring its source directory. A retry must still
    # find images whose removal failed or that acquired a temporary reference.
    write(IMAGE_LEDGER, {'format':1,'images':sorted(ids)})
    protected |= referenced_images()
    result = []
    candidates = sorted(ids - protected)
    rows = []
    missing = set()
    for identity in candidates:
        value = native_retention().image_row(identity)
        if value is not None: rows.append({'Id': value['id'], 'RepoTags': value['tags'], 'Created': value['created']})
        else: missing.add(identity)
    if missing: write(IMAGE_LEDGER, {'format':1,'images':sorted(ids-missing)})
    for row in rows:
        identity = row['Id']
        tags = row.get('RepoTags') or []
        if tags and all(tag.startswith('royal-game:') for tag in tags):
            result.append({'id': identity, 'tags': sorted(tags), 'created': row['Created']})
    return sorted(result, key=lambda row: row['created'], reverse=True)


def referenced_images():
    # The installed helper retries known periodic containers that exit during inspection.
    return {row['image'] for row in native_retention().container_rows()}


def verify(plan):
    healthy()
    require(persistent_services() == plan['services'], 'A persistent container changed')
    require(configuration() == plan['configuration'], 'Production configuration changed')
    require(modules() == plan['modules'] and sha(MODULE_STATE / 'host.json') == plan['moduleHostContract'], 'External modules changed')
    require(all(sha(row['path']) == row['sha256'] for row in plan['proofs']), 'Retained recovery file changed')
    require(docker_object('image', plan['rollbackImage'])['Id'] == plan['rollbackImage'], 'Rollback image disappeared')
    program = json.loads(run(['docker', 'exec', 'royal-game-1', 'node', '-e', plan['programHashCommand']]))
    require(program == read(RELEASES / plan['release'] / 'build-result.json')['program'], 'Running program changed')


def apply(plan, state):
    require(sha(RETENTION / 'policy.json') == plan['oldPolicySha256'], 'Retention policy changed since review')
    validate_selection(plan['entries'], plan['keep'])
    if not plan.get('skipImageCleanup'):
        current_images = {row['id']: row for row in image_candidates({plan['currentImage'], plan['rollbackImage']})}
        require(all(current_images.get(row['id']) == row for row in plan['images']), 'Reviewed image changed since review')
    write(state / 'policy-before.json', read(RETENTION / 'policy.json'))
    # Rebind the existing timer before deleting the stale versions it used to protect.
    verify(plan)
    write(RETENTION / 'policy.json', plan['policy'])
    removed = []
    for row in plan['entries']:
        remove_entry(row, plan['keep'])
        removed.append(row['path'])
        write(state / 'progress.json', {'removedEntries': removed})
    removed_tags, retained_images = [], []
    for row in plan['images']:
        referenced = referenced_images()
        require(row['id'] not in referenced | {plan['currentImage'], plan['rollbackImage']}, 'Image acquired a container reference')
        try:
            actual = docker_object('image', row['id'])
        except subprocess.CalledProcessError:
            continue
        require(sorted(actual.get('RepoTags') or []) == row['tags'], 'Image tags changed after review')
        for tag in row['tags']:
            result = subprocess.run(['docker', 'image', 'rm', '--no-prune', tag], capture_output=True, text=True, timeout=120)
            if result.returncode == 0:
                removed_tags.append(tag)
            else:
                retained_images.append(row['id'])
        write(state / 'image-progress.json', {'removedTags': removed_tags, 'dockerRetainedImages': sorted(set(retained_images))})
    verify(plan)
    require(read(RETENTION / 'policy.json') == plan['policy'], 'Adopted policy changed')
    require(all(not Path(row['path']).exists() and not Path(row['path']).is_symlink()
                for row in plan['entries']), 'Reviewed history entries remain')
    after = shutil.disk_usage(LIVE)
    result = {'ok': True, 'atUtc': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
              'release': plan['release'], 'sourceCommit': plan['sourceCommit'], 'currentImage': plan['currentImage'],
              'rollbackImage': plan['rollbackImage'], 'retainedHistory': plan['keep'],
              'removedEntries': len(removed), 'removedImageTags': len(removed_tags),
              'dockerRetainedImages': sorted(set(retained_images)), 'freeBefore': plan['freeBefore'],
              'freeAfter': after.free, 'freedBytes': after.free - plan['freeBefore'],
              'containersUnchanged': True, 'configurationUnchanged': True, 'externalModulesUnchanged': True,
              'databaseRestored': False, 'volumesDeleted': False, 'healthOk': True,
              'verificationPasses': 2, 'rollbackImageProof': plan.get('rollbackImageProof')}
    result['unplannedHistoryPreserved'] = [str(path) for root in ROOTS for path in root.iterdir()
                                         if str(path) not in plan['keep'] and not path.name.endswith('.lock')]
    write(state / 'result.json', result)
    return result


def verified_program_archive(path, metadata):
    """Published source-archive digests attest the installer's complete source check."""
    if path.name not in {'source.tgz', 'source.tar.gz', 'source.tar', 'source-delta.tgz', 'game-source.tgz', 'game-source.tar.gz'}: return False
    expected = set()
    for row in metadata:
        value = row.get('sourceBackupSha256')
        if isinstance(value, str): expected.add(value)
        backup = row.get('backup')
        if isinstance(backup, dict):
            for key in ['sha256', 'sourceSha256', 'sourceArchiveSha256']:
                value = backup.get(key)
                if isinstance(value,str): expected.add(value)
    return bool(expected) and sha(path) in expected


def active_release_paths(proc_root=Path('/proc')):
    active = set()
    for path in proc_root.glob('[0-9]*/cmdline'):
        try: command = path.read_bytes().replace(b'\0',b' ').decode(errors='replace')
        except OSError: continue
        for match in re.finditer(re.escape(str(RELEASES)) + r'/([a-zA-Z0-9_.-]+)(?:/|\s|$)', command):
            active.add(str(RELEASES/match.group(1)))
        try:
            cwd = (path.parent/'cwd').resolve(strict=True)
            relative = cwd.relative_to(RELEASES.resolve())
            if relative.parts and re.fullmatch(r'[a-zA-Z0-9_.-]+',relative.parts[0]):
                active.add(str(RELEASES/relative.parts[0]))
        except (OSError,ValueError): pass
    return active


def pending_is_active(release, metadata, active, references, age):
    if not any((release/n).is_file() for n in ['install-manifest.json','build-result.json']): return False
    stages = [release/n for n in ['install-manifest.json','build-result.json','release-github.json'] if (release/n).is_file()]
    if not stages or any((release/n).exists() for n in ['published.json','recovered.json']): return False
    # Uploading a resumed preparation can update metadata without touching the folder mtime.
    age = min(age, time.time()-max(path.stat().st_mtime for path in stages))
    images = {m.get('image') for m in metadata if isinstance(m.get('image'),str)}
    return age < 86400 or str(release) in active or bool(images & references)


def safe_history_candidates(keep, extra_protected=()):
    """Preserve financial material, fresh work, and source without GitHub evidence."""
    allow = PRESERVED_COMMITS
    commits = set(read(allow)['commits']) if allow.exists() else set()
    require(not HISTORY_LEDGER.is_symlink(), 'Unsafe history evidence ledger')
    ledger = read(HISTORY_LEDGER) if HISTORY_LEDGER.exists() else {'format':1,'releases':{}}
    require(ledger.get('format') == 1 and isinstance(ledger.get('releases'),dict)
            and all(re.fullmatch('[a-zA-Z0-9_.-]+',name) and isinstance(rows,list)
                    and all(isinstance(row,dict) for row in rows) for name,rows in ledger['releases'].items()), 'Invalid history evidence ledger')
    retained, protected = set(keep), {Path(p) for p in extra_protected}
    reasons = {}
    active = active_release_paths()
    references = referenced_images()
    for root in ROOTS:
        for path in root.iterdir():
            if str(path) in retained or path.name.endswith('.lock'): continue
            release = RELEASES / path.name
            metadata = []
            for name in ['install-manifest.json', 'build-result.json', 'published.json', 'operator.json', 'release-github.json']:
                file = release / name
                if file.is_file() and not file.is_symlink():
                    try: metadata.append(read(file))
                    except (OSError, ValueError): pass
            metadata += ledger['releases'].get(path.name,[])
            source = next((m.get('sourceCommit') for m in metadata if m.get('sourceCommit')), None)
            receipt = next((m for m in metadata if m.get('format') == 1 and m.get('sourceCommit') == source and re.fullmatch('[a-f0-9]{40}', str(m.get('remoteMain', '')))), None)
            if source and (source in commits or receipt is not None):
                compact = []
                for item in metadata:
                    row = {k:item[k] for k in ['sourceCommit','sourceBackupSha256','image','format','remoteMain'] if k in item}
                    if isinstance(item.get('backup'),dict):
                        row['backup'] = {k:v for k,v in item['backup'].items() if k in ['sha256','sourceSha256','sourceArchiveSha256']}
                    if row and row not in compact: compact.append(row)
                ledger['releases'][path.name] = compact
            age = time.time() - path.lstat().st_mtime
            pending = pending_is_active(release,metadata,active,references,age)
            if (age < 600 or str(release) in active or pending
                    or not source or source not in commits and receipt is None):
                retained.add(str(path)); reasons[str(path)] = 'fresh, pending, or source not verified in GitHub'; continue
            if path.is_symlink(): continue
            if not path.is_dir():
                retained.add(str(path)); reasons[str(path)] = 'unclassified history entry'; continue
            for item in path.rglob('*'):
                if item.is_symlink(): continue
                lower = item.name.lower()
                sensitive = (lower.endswith(('.dump', '.sql', '.db', '.sqlite', '.sqlite3', '.key', '.pem', '.age'))
                             or lower.startswith('.env') or any(n in lower for n in ['financial', 'database-backup', 'private-config', 'credential', 'secret']))
                if sensitive: protected.add(item)
                elif item.is_file() and lower.endswith(('.tgz', '.tar.gz', '.tar', '.zip')):
                    if not verified_program_archive(item,metadata): protected.add(item)
    # Release descriptions may be removed before their backup files. Preserve
    # compact source evidence so an interrupted run can finish on its next pass.
    write(HISTORY_LEDGER, ledger)
    rows = deletion_candidates(retained, protected=protected)
    return rows, sorted(retained), sorted(str(p) for p in protected), reasons


def prepare_plan(release, skip_images=False):
    value = recovery(release)
    rows, retained, financial, reasons = safe_history_candidates(value['keep'], value.get('independentModuleProofs',()))
    value.update({'entries': rows, 'keep': sorted(set(value['keep']) | set(retained) | set(financial)),
                  'preservedFinancialFiles': [p for p in financial if p not in value.get('independentModuleProofs',())], 'retainedHistoryReasons': reasons,
                  'images': [] if skip_images else image_candidates({value['currentImage'], value['rollbackImage']}),
                  'skipImageCleanup': skip_images, 'freeBefore': shutil.disk_usage(LIVE).free})
    return value


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('operation', choices=['plan', 'apply'])
    parser.add_argument('--release', default='auto')
    parser.add_argument('--state', required=True)
    parser.add_argument('--plan-sha256')
    parser.add_argument('--skip-image-cleanup', action='store_true')
    parser.add_argument('--wait-seconds', type=int, default=0)
    args = parser.parse_args()
    require(os.geteuid() == 0, 'Run as the deployment operator')
    require(re.fullmatch('[a-z0-9][a-zA-Z0-9_.-]{0,79}', args.release), 'Invalid release identity')
    state = Path(args.state)
    require(state.parent == Path('/opt/royal-maintenance') and not state.is_symlink(), 'Invalid audit directory')
    state.mkdir(mode=0o700, parents=True, exist_ok=True)
    deadline = time.monotonic() + max(0, args.wait_seconds)
    while True:
        locks = []
        try:
            for path in [RELEASES / 'themed-publish.lock', LIVE / '.client-presentation-deploy.lock', MODULE_STATE / 'module.lock']:
                require(not path.is_symlink(), 'Deployment lock symlink')
                lock = path.open('a'); locks.append(lock)
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            break
        except BlockingIOError:
            for lock in reversed(locks): lock.close()
            if time.monotonic() >= deadline: raise
            time.sleep(min(5, max(0, deadline-time.monotonic())))
    plan_path = state / 'plan.json'
    if args.release == 'auto':
        current = healthy()
        args.release = select_current_release(current['Image'],current['Config'].get('Labels',{}).get('org.opencontainers.image.revision'))
    if args.operation == 'plan':
        require(not plan_path.exists(), 'Review plan already exists')
        value = prepare_plan(args.release, args.skip_image_cleanup)
        write(plan_path, value)
        print(json.dumps({'readOnly': True, 'release': args.release, 'keep': value['keep'],
                          'oldHistoryEntries': len(value['entries']), 'oldImages': len(value['images']),
                          'allocatedHistoryBytes': sum(row['allocatedBytes'] for row in value['entries']),
                          'sourceFilesVerified': value['sourceFiles'], 'rollbackProgramFilesVerified': value['rollbackProgramFiles'],
                          'planSha256': sha(plan_path)}))
    else:
        require(args.plan_sha256 and sha(plan_path) == args.plan_sha256, 'Reviewed plan checksum required')
        value = read(plan_path)
        require(value['release'] == args.release, 'Plan release differs')
        print(json.dumps(apply(value, state)))


if __name__ == '__main__':
    main()
