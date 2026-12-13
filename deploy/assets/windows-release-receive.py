"""Forced command for the dedicated Windows publisher. No shell, reads or arbitrary paths."""
import fcntl
import hashlib
import json
import os
import re
import sys
import tempfile
from pathlib import Path

VERSION = r'(?:0|[1-9][0-9]{0,4})(?:\.(?:0|[1-9][0-9]{0,4})){2}'


def require(ok):
    if not ok:
        raise ValueError('invalid Windows publication')


def atomic(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        tmp.write(data)
        os.fchmod(tmp.fileno(), 0o644)
    os.replace(tmp.name, path)


def receive(root, command, stream, role='legacy'):
    require(role in ('legacy', 'auto', 'operator', 'local'))
    if role != 'legacy':
        from windows_preview import transact, read
        require(command == 'preview-v2')
        folder = root / 'preview/x64'
        require(folder.resolve() == folder)
        with (folder / '.publish.lock').open('a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            data = stream.read(65537)
            require(len(data) <= 65536)
            return transact(folder, role, json.loads(data), read(Path('/etc/wotb-preview.json')))
    parts = command.split()
    require(len(parts) == 5)
    track, kind, version, size, digest = parts
    require(track == 'stable' and re.fullmatch(VERSION, version))
    require(re.fullmatch('[0-9a-f]{64}', digest) and re.fullmatch('[0-9]{1,10}', size))
    size = int(size)
    require(0 < size <= (1073741824 if kind == 'installer' else 65536))
    directory = root / track / 'x64'
    require(directory.is_dir() and directory.resolve() == directory)
    with (directory / '.publish.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        with tempfile.NamedTemporaryFile(dir=directory, delete=False) as tmp:
            staged = Path(tmp.name)
        try:
            sha = hashlib.sha256()
            with staged.open('wb') as out:
                remaining = size
                while remaining:
                    chunk = stream.read(min(remaining, 1048576))
                    require(chunk)
                    sha.update(chunk)
                    out.write(chunk)
                    remaining -= len(chunk)
            require(not stream.read(1) and sha.hexdigest() == digest)
            filename = 'WoTBTools-' + version + '-x64-Setup.exe'
            if kind == 'withdraw':
                require(staged.read_bytes() == b'withdraw')
                atomic(directory / 'download.json', b'{"enabled":false}')
                if track == 'stable':
                    atomic(directory / 'latest.yml', b'{"withdrawn":true}')
                return
            require(not version.startswith('0.'))
            if kind in ('installer', 'record'):
                if kind == 'installer':
                    target = directory / filename
                else:
                    require(track == 'stable')
                    folder = directory / version
                    folder.mkdir(mode=0o755, exist_ok=True)
                    require(folder.resolve() == folder)
                    target = folder / 'release.json'
                if target.exists():
                    with target.open('rb') as prior:
                        require(hashlib.file_digest(prior, 'sha256').hexdigest() == digest)
                else:
                    staged.chmod(0o644)
                    os.link(staged, target)
                return
            require(kind == 'download' or (track == 'stable' and kind == 'feed'))
            value = json.loads(staged.read_bytes())
            record = value['windows'] if kind == 'feed' else value
            require(record['appId'] == 'com.wotbtools.desktop' and record['channel'] == track)
            require(record['version'] == version and record['file'] == filename and record['arch'] == 'x64')
            require(re.fullmatch('[0-9a-f]{64}', record['sha256']))
            if kind == 'download':
                require(value['enabled'] is True)
            if track == 'stable':
                canonical = json.loads((directory / version / 'release.json').read_bytes())
                require({k: v for k, v in record.items() if k != 'enabled'} == canonical)
                if kind == 'download':
                    require(json.loads((directory / 'latest.yml').read_bytes())['windows'] == canonical)
            high = directory / '.highest.json'
            if high.exists():
                last = json.loads(high.read_bytes())
                newer = tuple(map(int, version.split('.'))) > tuple(map(int, last['version'].split('.')))
                require(newer or (version == last['version'] and record['sha256'] == last['sha256']))
            atomic(high, json.dumps(dict(version=version, sha256=record['sha256'])).encode())
            atomic(directory / ('latest.yml' if kind == 'feed' else 'download.json'), staged.read_bytes())
        finally:
            staged.unlink(missing_ok=True)


if __name__ == '__main__':
    try:
        role = sys.argv[1] if len(sys.argv) == 2 else 'legacy'
        command = 'preview-v2' if role == 'local' else os.environ.get('SSH_ORIGINAL_COMMAND', '')
        result = receive(Path('/srv/wotb-downloads/windows'), command, sys.stdin.buffer, role)
        if result:
            print(json.dumps(result))
    except (OSError, KeyError, ValueError, TypeError):
        sys.exit('Windows publication rejected')
