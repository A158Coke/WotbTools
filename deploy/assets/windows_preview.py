"""Preview protocol v2. Caller holds the channel lock for the entire transaction."""
import base64
import hashlib
import json
import os
import re
import tempfile


def check(ok):
    if not ok:
        raise ValueError('Preview request rejected')


def encode(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), allow_nan=False).encode()


def identity(record):
    return hashlib.sha256(encode(record)).hexdigest()


def replace(path, value, public=False):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        try:
            tmp.write(encode(value))
            tmp.flush()
            os.fchmod(tmp.fileno(), 0o644 if public else 0o600)
            os.fsync(tmp.fileno())
            tmp.close()
            os.replace(tmp.name, path)
            fd = os.open(path.parent, os.O_DIRECTORY)
            try:
                os.fsync(fd)
            finally:
                os.close(fd)
        finally:
            if os.path.exists(tmp.name):
                os.unlink(tmp.name)


def version(v):
    check(re.fullmatch(r'0(?:\.(?:0|[1-9][0-9]{0,4})){2}', v))
    parts = tuple(map(int, v.split('.')))
    check(max(parts) < 65536)
    return parts


def validate(r, policy):
    v = r['version']
    version(v)
    expected = dict(schemaVersion=1, appId='com.wotbtools.desktop', channel='preview', os='win32',
                    arch='x64', delivery='share', releaseId='preview-x64-' + v,
                    file=f'WoTBTools-preview-{v}-x64-Setup.exe', frontendSource=r['source'],
                    publisher=policy['publisher'], pin=policy['pin'])
    check(policy['mode'] == 'preview-policy' and policy['schemaVersion'] == 2 and
          policy['channel'] == 'preview' and policy['enabled'] is True)
    check(all(r[k] == val for k, val in expected.items()) and type(r['schemaVersion']) is int)
    check(set(r) == set(expected) | set(('version source sha256 sha512 size url minimumOs electronVersion '
          'bridgeVersion frontendEntryFile frontendEntrySha256 wasmCommit wasmRelease wasmSha256 wasmBytes '
          'createdAt notes notice').split()))
    check(all(isinstance(x, str) and 0 < len(x) <= 2048 for k, x in r.items()
              if k not in ('schemaVersion', 'bridgeVersion', 'size', 'wasmBytes')))
    check(all(type(r[k]) is int and 0 < r[k] <= 1073741824 for k in ('size', 'bridgeVersion', 'wasmBytes')))
    check(all(re.fullmatch('[0-9a-f]{64}', r[k]) for k in ('pin', 'sha256', 'frontendEntrySha256', 'wasmSha256')))
    check(re.fullmatch('[0-9a-f]{40}', r['source']) and re.fullmatch('[0-9a-f]{40}', r['wasmCommit']))
    check(len(base64.b64decode(r['sha512'], validate=True)) == 64)
    check(r['notes'] == 'https://github.com/A158Coke/WotbTools/commit/' + r['source'])
    check(re.fullmatch('https://cloud[.]tsinghua[.]edu[.]cn/d/[a-zA-Z0-9]+/', r['url'])
          and r['url'] in policy['directories'])


def read(path):
    check(path.is_file() and not path.is_symlink())
    return json.loads(path.read_bytes())


def transact(folder, role, req, policy):
    op = req['op']
    check(req['protocol'] == 2 and op in {
        'auto': ('status', 'publish', 'rollback'),
        'operator': ('status', 'publish', 'resume', 'rollback', 'withdraw'),
        'local': ('migrate',),
    }[role])
    pointer = folder / 'download.json'
    current = read(pointer)
    archive = folder / '.preview'
    archive.mkdir(mode=0o700, exist_ok=True)
    check(archive.resolve() == archive)

    def load(v):
        version(v)
        r = read(archive / v)['record']
        validate(r, policy)
        check(r['version'] == v)
        return r

    def register(r, evidence):
        validate(r, policy)
        path = archive / r['version']
        if path.exists():
            check(identity(load(r['version'])) == identity(r))
        else:
            replace(path, dict(record=r, evidence=evidence))

    def reply(result, state):
        p = state['publication']
        previous = load(p['previous']) if p['previous'] else None
        return dict(protocol=2, result=result, state=state, previous=previous)

    if op == 'migrate':
        check('publication' not in current and current.pop('enabled') is True)
        check(identity(current) == req['identity'])
        high = read(folder / '.highest.json')
        check(all(high[k] == current[k] for k in ('version', 'sha256')))
        register(current, 'verified migration')
        p = dict(schema=2, revision=1, current=identity(current), previous=None,
                 high=current['version'], highIdentity=identity(current), blocked=False)
        state = dict(current, enabled=True, publication=p)
        replace(pointer, state, True)
        return reply('migrated', state)

    p = current['publication']
    active = load(current['version'])
    check(p['schema'] == 2 and p['current'] == identity(active) and
          current == dict(active, enabled=current['enabled'], publication=p) and
          identity(load(p['high'])) == p['highIdentity'])
    if op == 'status':
        return reply('ready', current)
    target = active if op == 'withdraw' else req['record']
    validate(target, policy)
    check(set(req) == ({'protocol', 'op', 'expected'} if op == 'withdraw' else
                       {'protocol', 'op', 'expected', 'record', 'evidence'}))
    if op in ('publish', 'resume') and current['enabled'] and identity(target) == p['current']:
        return reply('already-published', current)
    if req['expected'] != dict(revision=p['revision'], current=p['current']):
        return reply('conflict', current)
    v = target['version']
    new = dict(p, revision=p['revision'] + 1, current=identity(target))
    if op != 'withdraw':
        evidence = req['evidence']
        check(set(evidence) == {'run', 'attempt', 'sha256', 'source', 'kind'} and
              all(re.fullmatch('[1-9][0-9]{0,19}', evidence[k]) for k in ('run', 'attempt')) and
              evidence['sha256'] == target['sha256'] and evidence['source'] == target['source'])
        check(evidence['kind'] in (('rollback',) if op == 'rollback' else
              ('smoke',) if role == 'auto' else ('smoke', 'manual')))
        new.update(run=evidence['run'], attempt=evidence['attempt'])
    if op == 'withdraw':
        new.update(blocked=True)
    elif op == 'rollback':
        check(current['enabled'] and not p['blocked'] and v == p['previous'] and
              identity(load(v)) == identity(target) and version(v) < version(active['version']))
        new.update(previous=None, blocked=True)
    else:
        if version(v) < version(p['high']):
            return reply('superseded', current)
        if v == p['high']:
            check(op == 'resume' and p['blocked'] and identity(target) == p['highIdentity'])
        register(target, evidence)
        previous = active['version'] if current['enabled'] and active != target else p['previous']
        new.update(previous=previous, high=v, highIdentity=identity(target), blocked=False)
    state = dict(target, enabled=op != 'withdraw', publication=new)
    receipt = reply('published', state)
    replace(pointer, state, True)
    return receipt
