import hashlib
import io
import json
import runpy
import tempfile
import unittest
from pathlib import Path

receive = runpy.run_path(str(Path(__file__).with_name('windows-release-receive.py')))['receive']


class Publication(unittest.TestCase):
    def test_stable_immutable_install_and_withdrawal(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            folder = root / 'stable/x64'
            folder.mkdir(parents=True)

            def send(kind, data):
                digest = hashlib.sha256(data).hexdigest()
                receive(root, f'stable {kind} 1.0.0 {len(data)} {digest}', io.BytesIO(data))

            send('installer', b'first')
            send('installer', b'first')
            with self.assertRaises(ValueError):
                send('installer', b'replacement')
            send('withdraw', b'withdraw')
            self.assertFalse(json.loads((folder / 'download.json').read_bytes())['enabled'])
            self.assertEqual((folder / 'WoTBTools-1.0.0-x64-Setup.exe').read_bytes(), b'first')


class Preview(unittest.TestCase):
    def record(self, v):
        import base64
        source = 'a' * 40
        return dict(version=v, schemaVersion=1, appId='com.wotbtools.desktop', channel='preview',
                    os='win32', arch='x64', delivery='share', releaseId='preview-x64-' + v,
                    file=f'WoTBTools-preview-{v}-x64-Setup.exe', frontendSource=source, source=source,
                    publisher=self.policy['publisher'], pin=self.policy['pin'], url=self.policy['directories'][0],
                    size=100, sha256='b'*64, sha512=base64.b64encode(bytes(64)).decode(), minimumOs='Windows',
                    electronVersion='45', bridgeVersion=1, frontendEntryFile='assets/main.js',
                    frontendEntrySha256='c'*64, wasmCommit=source, wasmRelease='v1', wasmSha256='d'*64,
                    wasmBytes=50, createdAt='today', notes='https://github.com/A158Coke/WotbTools/commit/'+source,
                    notice='Preview')

    def setUp(self):
        import windows_preview as protocol
        self.protocol = protocol
        self.policy = dict(mode='preview-policy', schemaVersion=2, enabled=True, channel='preview',
                           pin='a'*64, publisher='fixture', directories=['https://cloud.tsinghua.edu.cn/d/test/'])
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name).resolve() / 'preview/x64'
        self.folder.mkdir(parents=True)
        self.pointer = self.folder / 'download.json'
        self.old, self.new = self.record('0.9.9'), self.record('0.9.10')
        self.pointer.write_text(json.dumps(dict(self.old, enabled=True)))
        (self.folder / '.highest.json').write_text(json.dumps(self.old))
        self.send(dict(op='migrate', identity=protocol.identity(self.old)), 'local')

    def send(self, payload, role='auto'):
        return self.protocol.transact(self.folder, role, dict(protocol=2, **payload), self.policy)

    def request(self, op, record=None):
        p = json.loads(self.pointer.read_bytes())['publication']
        req = dict(op=op, expected=dict(revision=p['revision'], current=p['current']))
        if record:
            req.update(record=record, evidence=dict(run='10', attempt='1', source=record['source'],
                       sha256=record['sha256'], kind='rollback' if op == 'rollback' else 'smoke'))
        return req

    def test_retry_rollback_pause_and_explicit_resume(self):
        publish = self.request('publish', self.new)
        self.send(publish)
        self.assertEqual(self.send(publish)['result'], 'already-published')
        rollback = self.request('rollback', self.old)
        self.assertEqual(self.send(rollback)['state']['publication']['high'], self.new['version'])
        self.assertEqual(self.send(rollback)['result'], 'conflict')
        with self.assertRaises(ValueError):
            self.send(self.request('publish', self.new))
        with self.assertRaises(ValueError):
            self.send(self.request('resume', self.new))
        self.send(self.request('resume', self.new), 'operator')
        self.assertEqual(self.send(rollback)['result'], 'conflict')
        self.send(self.request('withdraw'), 'operator')
        with self.assertRaises(ValueError):
            self.send(self.request('publish', self.new))
        self.assertEqual(self.send(self.request('publish', self.old))['result'], 'superseded')
        self.assertTrue(self.send(self.request('resume', self.new), 'operator')['state']['enabled'])

    def test_crash_before_pointer_commit_and_conflicting_orphan(self):
        from unittest.mock import patch
        old = self.pointer.read_bytes()
        original = self.protocol.replace

        def interrupt(path, *args):
            if path == self.pointer:
                raise OSError('interrupted')
            original(path, *args)

        with patch.object(self.protocol, 'replace', interrupt), self.assertRaises(OSError):
            self.send(self.request('publish', self.new))
        self.assertEqual(old, self.pointer.read_bytes())
        with self.assertRaises(ValueError):
            self.send(self.request('publish', dict(self.new, sha256='e'*64)))
        self.send(self.request('publish', self.new))

    def test_policy_and_legacy_isolation(self):
        old = self.pointer.read_bytes()
        for change in [dict(source='b'*40), dict(pin='b'*64), dict(url='https://example.org/'),
                       dict(publication={}), dict(channel='stable'), dict(size=True), dict(version='../')]:
            with self.assertRaises(ValueError):
                self.send(self.request('publish', dict(self.new, **change)))
        digest = hashlib.sha256(b'withdraw').hexdigest()
        for role, track in [('legacy', 'preview'), ('auto', 'stable'), ('operator', 'stable')]:
            with self.assertRaises(ValueError):
                receive(self.folder.parent.parent, f'{track} withdraw 0.0.0 8 {digest}', io.BytesIO(b'withdraw'), role)
        self.assertEqual(old, self.pointer.read_bytes())


if __name__ == '__main__':
    unittest.main()
