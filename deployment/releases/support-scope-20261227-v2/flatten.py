"""Copy the production image into one layer and prove that every file and setting is the same.

Docker refuses an image of about 298 layers ("mount options is too long"), and every release adds one.
The copy is a new tag next to the old image: nothing running is touched and no publication lock is needed.
Usage on the backend host: python3 -B flatten.py <image id> <new tag of royal-game>; the proof goes to flat.json.
"""
from pathlib import Path
from urllib.parse import quote
import hashlib, http.client, importlib.util, json, re, shutil, socket, sys, tarfile, uuid

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parent
LABEL = 'royal.flat.build'
SETTINGS = ['User', 'WorkingDir', 'Env', 'Entrypoint', 'Cmd', 'ExposedPorts', 'Healthcheck', 'Volumes', 'StopSignal', 'Shell', 'OnBuild', 'Labels']
GIB = 1024 ** 3


def require(value, message):
    if not value:
        raise RuntimeError(message)


def tool():
    spec = importlib.util.spec_from_file_location('flat_engine_build', ROOT / 'engine-build.py')
    engine = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(engine)
    return engine


def request(method, path, body=None, headers=None):
    connection = http.client.HTTPConnection('localhost', timeout=900)
    connection.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    connection.sock.settimeout(900)
    connection.sock.connect('/var/run/docker.sock')
    connection.request(method, path, body, headers or {})
    answer = connection.getresponse()
    require(answer.status in {200, 201, 204}, 'Docker request failed: ' + method + ' ' + path.split('?')[0] + ' ' + str(answer.status))
    return connection, answer


def export(engine, image, target):
    """Write the files of an image as a tar. The container is created and never started."""
    owner, identity = uuid.uuid4().hex, None
    try:
        created = json.loads(engine.engine('POST', '/containers/create?name=royal-flat-build-' + owner, {
            'Image': image, 'Labels': {LABEL: owner}, 'HostConfig': {'NetworkMode': 'none', 'CapDrop': ['ALL']}}))
        identity = created['Id']
        require(re.fullmatch('[a-f0-9]{64}', identity), 'Invalid staging container')
        connection, answer = request('GET', '/containers/' + identity + '/export')
        try:
            with target.open('xb') as file:
                shutil.copyfileobj(answer, file, 1024 ** 2)
        finally:
            connection.close()
    finally:
        if identity:
            state = json.loads(engine.engine('GET', '/containers/' + identity + '/json'))
            require(state['Config']['Labels'].get(LABEL) == owner and not state['State']['Running'], 'Staging container changed')
            engine.engine('DELETE', '/containers/' + identity + '?v=true')


def files(path):
    """Everything a tar says about each file: kind, rights, owner, time, attributes and the bytes themselves."""
    rows = {}
    with tarfile.open(path) as archive:
        for entry in archive:
            digest = None
            if entry.isreg():
                source, value = archive.extractfile(entry), hashlib.sha256()
                while chunk := source.read(1024 ** 2):
                    value.update(chunk)
                digest = value.hexdigest()
            name = entry.name.rstrip('/')
            require(name not in rows, 'Repeated file in the image: ' + name)
            extra = {key: value for key, value in entry.pax_headers.items() if 'xattr' in key.lower()}
            rows[name] = [entry.type.decode(), entry.mode, entry.uid, entry.gid, entry.linkname, digest, extra,
                          entry.devmajor, entry.devminor, int(entry.mtime)]
    return rows


def changes(config):
    """The settings of the image as the instructions the import accepts."""
    rows = ['ENV ' + name + '=' + json.dumps(value) for name, value in (row.split('=', 1) for row in config.get('Env') or [])]
    rows += ['LABEL ' + json.dumps(name) + '=' + json.dumps(value) for name, value in (config.get('Labels') or {}).items()]
    rows += ['EXPOSE ' + port for port in config.get('ExposedPorts') or {}]
    if config.get('WorkingDir'): rows.append('WORKDIR ' + config['WorkingDir'])
    if config.get('User'): rows.append('USER ' + config['User'])
    if config.get('Entrypoint'): rows.append('ENTRYPOINT ' + json.dumps(config['Entrypoint']))
    if config.get('Cmd'): rows.append('CMD ' + json.dumps(config['Cmd']))
    require(not any('$' in row or '\n' in row for row in rows), 'A setting needs a review')
    return rows


# Docker writes these into every container it creates; they never belong to the image.
OWN = {'.dockerenv', 'dev', 'dev/console', 'dev/pts', 'dev/shm', 'etc', 'etc/hostname', 'etc/hosts', 'etc/mtab', 'etc/resolv.conf', 'proc', 'sys', ''}


def compare(old, new):
    require(set(old) == set(new), 'Files differ: ' + ', '.join(sorted(set(old) ^ set(new))[:8]))
    wrong = [name for name in old if (old[name][:-1] if name in OWN else old[name]) != (new[name][:-1] if name in OWN else new[name])]
    require(not wrong, 'Files changed: ' + ', '.join(sorted(wrong)[:8]))


def main():
    require(len(sys.argv) == 3 and re.fullmatch('sha256:[a-f0-9]{64}', sys.argv[1]) and re.fullmatch('[a-z0-9-]+', sys.argv[2]), 'Unexpected arguments')
    parent, tag = sys.argv[1:]
    require(not (ROOT / 'flat.json').exists(), 'The proof already exists')
    engine = tool()
    old = engine.metadata(parent)
    require(shutil.disk_usage(ROOT).free > 13 * GIB, 'Not enough space for the copy')
    first, second = ROOT / 'old.tar', ROOT / 'flat.tar'
    try:
        export(engine, parent, first)
        size = first.stat().st_size
        query = ''.join('&changes=' + quote(row, safe='') for row in changes(old['Config']))
        connection, answer = request('POST', '/images/create?fromSrc=-&repo=royal-game&tag=' + tag + query, first.open('rb'),
                                     {'Content-Type': 'application/x-tar', 'Content-Length': str(size)})
        lines = [json.loads(line) for line in answer.read().decode().splitlines() if line.strip()]
        connection.close()
        require(lines and not any('error' in line for line in lines), 'Import failed: ' + str(lines[-1:]))
        flat = lines[-1]['status']
        require(re.fullmatch('sha256:[a-f0-9]{64}', flat), 'Uncertain image: ' + flat)
        before = files(first)
        first.unlink()
        new = engine.metadata(flat)
        require(len(new['RootFS']['Layers']) == 1, 'The copy has more than one layer')
        for key in SETTINGS:
            require((old['Config'].get(key) or None) == (new['Config'].get(key) or None), 'Setting differs: ' + key)
        export(engine, flat, second)
        after = files(second)
        compare(before, after)
    finally:
        first.unlink(missing_ok=True)
        second.unlink(missing_ok=True)
    proof = {'parent': parent, 'parentLayers': old['RootFS']['Layers'], 'image': flat, 'layers': new['RootFS']['Layers'], 'files': len(after),
             'bytes': size, 'filesSha256': hashlib.sha256(json.dumps(after, sort_keys=True).encode()).hexdigest(), 'toolSha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest()}
    (ROOT / 'flat.json').write_text(json.dumps(proof, indent=1) + '\n')
    print(json.dumps({**proof, 'parentLayers': len(proof['parentLayers']), 'layers': 1}))


if __name__ == '__main__':
    main()
