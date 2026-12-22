import tempfile
import io
import json
from hashlib import sha256
from pathlib import Path
import unittest
from unittest.mock import MagicMock, patch

import stage_objects as staging

cloud = staging.cloud
PATH = "v/11.22.0/index.json"
BODY = b"fixture bytes"
DIGEST = sha256(BODY).hexdigest()
IDENTITY = {"sha256": DIGEST, "bytes": len(BODY)}
SNAPSHOT = {"schema": 2, "share": "0123456789abcdefabcd", "files": {PATH: IDENTITY}}


class UpstreamBody(io.BytesIO):
    status = 200

    def getheader(self, name, default=None):
        return str(len(BODY)) if name == "Content-Length" else default


class VerifyReadbackTest(unittest.TestCase):
    def test_short_response_is_retried_until_the_exact_body_passes(self):
        with (
            patch.object(cloud, "open_cloud", side_effect=[UpstreamBody(BODY[:-1]), UpstreamBody(BODY)]) as get,
            patch.object(cloud.time, "sleep") as delay,
        ):
            cloud.verify(SNAPSHOT, 1)
        self.assertEqual(get.call_count, 2)
        delay.assert_called_once()

    def test_full_length_sha_mismatch_is_terminal(self):
        with (
            patch.object(cloud, "open_cloud", return_value=UpstreamBody(b"z" * len(BODY))) as get,
            patch.object(cloud.time, "sleep") as delay,
            self.assertRaisesRegex(ValueError, "index.json: SHA-256 mismatch"),
        ):
            cloud.verify(SNAPSHOT, 1)
        get.assert_called_once()
        delay.assert_not_called()


class StagingTest(unittest.TestCase):
    def setUp(self):
        self.stored = None
        self.lookups = []
        self.delay = self.enterContext(patch.object(staging, "sleep"))
        self.uploads = []
        self.queued = []
        self.enterContext(patch.object(staging, "api", self.api))
        self.enterContext(patch.object(staging, "upload", self.upload))
        self.enterContext(patch.object(staging, "read_public", self.read_public))
        self.enterContext(patch.object(staging, "download", self.download))

    def api(self, _token, path):
        if path.startswith("dir/"):
            return 200, b"[]"
        if path.startswith("file/detail/"):
            if self.lookups:
                return self.lookups.pop(0), b"{}"
            return (404 if self.stored is None else 200), b"{}"
        if path.startswith("upload-link/"):
            return 200, json.dumps("fixture").encode()
        raise AssertionError(path)

    def upload(self, _target, folder, digest, size, source, **options):
        source.seek(0)
        self.assertEqual((digest, size, source.read()), (DIGEST, len(BODY), BODY))
        self.uploads.append((folder, options))
        self.stored, status = self.queued.pop(0)
        if isinstance(status, Exception):
            raise status
        return status

    def read_public(self, _share, _remote, entry):
        if isinstance(self.stored, Exception):
            raise self.stored
        staging.check_stream(io.BytesIO(self.stored), entry)

    def download(self, logical, entry, output):
        self.assertEqual((logical, entry), (PATH, IDENTITY))
        output.write(BODY)

    def stage(self):
        staging.stage(SNAPSHOT, {DIGEST: PATH}, [], 1, "fixture")

    def test_missing_after_upload_retries_with_different_framing(self):
        self.queued.extend([(None, 503), (BODY, 200)])
        self.stage()
        self.assertEqual(self.stored, BODY)
        self.assertEqual([options for _, options in self.uploads], [{"attempt": 0}, {"attempt": 1}])
        self.delay.assert_called_once()

    def test_corrupt_copy_after_write_is_not_replaced(self):
        self.queued.append((BODY + b"\\r", 200))
        with self.assertRaises(ValueError):
            self.stage()
        self.assertEqual(len(self.uploads), 1)

    def test_dropped_upload_response_is_reconciled_by_readback(self):
        self.queued.append((BODY, ConnectionResetError()))
        self.stage()
        self.assertEqual(len(self.uploads), 1)

    def test_unknown_state_after_post_never_retries_upload(self):
        self.lookups = [404, 404, 503]
        self.queued.append((None, 503))
        with self.assertRaises(ValueError):
            self.stage()
        self.assertEqual(len(self.uploads), 1)

    def test_other_writer_published_while_preparing_object(self):
        self.lookups = [404, 200]
        self.stored = BODY
        self.stage()
        self.assertEqual(self.uploads, [])

    def test_other_writer_published_during_retry_backoff(self):
        self.queued.append((None, 503))
        self.delay.side_effect = lambda _: setattr(self, "stored", BODY)
        self.stage()
        self.assertEqual(len(self.uploads), 1)

    def test_upload_attempts_are_bounded(self):
        self.queued = [(None, 502)] * staging.UPLOAD_ATTEMPTS
        with self.assertRaises(ValueError):
            self.stage()
        self.assertEqual(len(self.uploads), staging.UPLOAD_ATTEMPTS)

    def test_permanent_rejection_does_not_retry_or_log_grant(self):
        self.queued = [(None, 403)]
        with self.assertRaises(ValueError) as error:
            self.stage()
        self.assertIn("403", str(error.exception))
        self.assertNotIn("fixture", str(error.exception))
        self.assertEqual(len(self.uploads), 1)

    def test_source_must_identify_the_same_snapshot_object(self):
        with self.assertRaisesRegex(ValueError, "snapshot path"):
            staging.stage(SNAPSHOT, {DIGEST: "v/other/index.json"}, [], 1, "fixture")
        self.assertFalse(self.uploads)

    def test_local_objects_are_verified_and_deduplicated(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            obj = root / cloud.cloud_path(SNAPSHOT, PATH, IDENTITY)
            obj.parent.mkdir(parents=True)
            obj.write_bytes(b"x" * len(BODY))
            with self.assertRaises(ValueError):
                staging.stage(SNAPSHOT, {}, [root], 1, "fixture")
            self.assertFalse(self.uploads)
            obj.write_bytes(BODY)
            self.queued.append((BODY, 201))
            snapshot = dict(SNAPSHOT, files={PATH: IDENTITY, "versions.json": IDENTITY})
            staging.stage(snapshot, {}, [root], 1, "fixture")
            self.assertEqual(len(self.uploads), 1)

    def test_existing_corrupt_copy_is_reported_without_overwrite(self):
        self.stored = BODY + b"\r"
        with self.assertRaises(ValueError):
            self.stage()
        self.assertEqual(self.uploads, [])

    def test_readback_rate_limit_does_not_trigger_another_write(self):
        self.queued.append((cloud.UpstreamStatusError("lookup", 429), 200))
        with self.assertRaisesRegex(ValueError, "UpstreamStatusError"):
            self.stage()
        self.assertEqual(len(self.uploads), 1)


class TransportTest(unittest.TestCase):
    def test_rejection_survives_unreadable_post_body_and_missing_object(self):
        connection = MagicMock()
        response = connection.getresponse.return_value.__enter__.return_value
        response.status = 403
        response.read.side_effect = TimeoutError("body unavailable")
        target = json.dumps(f"https://{cloud.HOST}/seafhttp/upload-api/fixture").encode()
        replies = [(200, b"[]"), (404, b""), (404, b""), (200, target), (404, b"")]
        with (
            patch.object(staging, "api", side_effect=replies) as api,
            patch.object(staging, "download", side_effect=lambda _, __, file: file.write(BODY)),
            patch.object(staging, "HTTPSConnection", return_value=connection),
            patch.object(staging, "sleep") as delay,
            self.assertRaisesRegex(staging.StagingError, "403"),
        ):
            staging.stage(SNAPSHOT, {DIGEST: PATH}, [], 1, "fixture")
        self.assertTrue(api.call_args.args[1].startswith("file/detail/"))
        connection.putrequest.assert_called_once()
        response.read.assert_not_called()
        delay.assert_not_called()

    def test_public_read_restarts_after_truncation_but_not_digest_mismatch(self):
        with patch.object(staging, "sleep"), patch.object(cloud, "open_cloud", side_effect=[
            UpstreamBody(BODY[:-1]), UpstreamBody(BODY), UpstreamBody(b"x" * len(BODY)),
        ]) as get:
            staging.read_public(SNAPSHOT["share"], PATH, IDENTITY)
            self.assertEqual(get.call_count, 2)
            with self.assertRaises(ValueError):
                staging.read_public(SNAPSHOT["share"], PATH, IDENTITY)
            self.assertEqual(get.call_count, 3)

    def test_upload_changes_only_framing_and_never_sends_replace(self):
        lengths = []
        for attempt in range(staging.UPLOAD_ATTEMPTS):
            connection = MagicMock()
            connection.getresponse.return_value.__enter__.return_value.status = 200
            endpoint = f"https://{cloud.HOST}/seafhttp/upload-api/fixture"
            with patch.object(staging, "HTTPSConnection", return_value=connection):
                staging.upload(endpoint, "/public", DIGEST, len(BODY), io.BytesIO(BODY), attempt=attempt)
            start, stream, end = [call.args[0] for call in connection.send.call_args_list]
            self.assertNotIn(b'name="replace"', start)
            self.assertEqual(stream.read(), BODY)
            length = len(start) + len(BODY) + len(end)
            connection.putheader.assert_any_call("Content-Length", str(length))
            lengths.append(length)
        self.assertEqual(len(set(lengths)), staging.UPLOAD_ATTEMPTS)

    def test_invalid_upload_host_is_rejected_before_connecting(self):
        with patch.object(staging, "HTTPSConnection") as connect, self.assertRaises(ValueError):
            staging.upload("https://other.invalid/seafhttp/upload-api/fixture", "/public", DIGEST,
                           len(BODY), io.BytesIO(BODY), attempt=0)
        connect.assert_not_called()


if __name__ == "__main__":
    unittest.main()
