import hashlib
import io
import json
import runpy
import tempfile
import unittest
from pathlib import Path

receive = runpy.run_path(str(Path(__file__).with_name('windows-release-receive.py')))['receive']


class Publication(unittest.TestCase):
    def test_scoped_immutable_install_and_withdrawal(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            folder = root / 'preview/x64'
            folder.mkdir(parents=True)
            def send(kind, data, version='0.9.0'):
                digest = hashlib.sha256(data).hexdigest()
                receive(root, f'preview {kind} {version} {len(data)} {digest}', io.BytesIO(data))
            send('installer', b'first')
            send('installer', b'first')
            with self.assertRaises(ValueError):
                send('installer', b'replacement')
            for kind in ['../other', 'feed', 'record']:
                with self.assertRaises((ValueError, KeyError)):
                    send(kind, b'{}')
            with self.assertRaises(ValueError):
                send('installer', b'other', '../stable')
            record = dict(appId='com.wotbtools.desktop', channel='preview', version='0.9.0',
                          file='WoTBTools-preview-0.9.0-x64-Setup.exe', arch='x64', signature='fixture',
                          enabled=True, sha256=hashlib.sha256(b'first').hexdigest())
            send('download', json.dumps(record).encode())
            send('withdraw', b'withdraw')
            self.assertFalse(json.loads((folder / 'download.json').read_bytes())['enabled'])
            self.assertEqual((folder / record['file']).read_bytes(), b'first')
            self.assertFalse((folder / 'latest.yml').exists())
            record.update(version='0.8.0', file='WoTBTools-preview-0.8.0-x64-Setup.exe')
            with self.assertRaises(ValueError):
                send('download', json.dumps(record).encode(), '0.8.0')


if __name__ == '__main__':
    unittest.main()
