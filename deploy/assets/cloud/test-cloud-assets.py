import gzip
import cloud_assets as cloud
from contextlib import contextmanager
from hashlib import sha256
from http.client import HTTPConnection
import io
import json
from pathlib import Path
import tempfile
from threading import Thread
import unittest
from unittest.mock import Mock, patch

BODY = b"0123456789"
GLB = "v/11.21.0/glb/asset name.glb"
SHARE = "0123456789abcdefabcd"


class Response(io.BytesIO):
    def __init__(self, body, status, headers):
        super().__init__(body)
        self.status = status
        self.headers = headers
        self.length = len(body)

    def getheader(self, name, default=None):
        return self.headers.get(name, default)


class GatewayTest(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(tempfile.TemporaryDirectory())
        self.index = Path(directory) / "index.json"
        entry = {"bytes": len(BODY), "sha256": sha256(BODY).hexdigest()}
        self.config = {
            "schema": 1, "share": SHARE, "default": "11.21.0",
            "files": dict.fromkeys(["versions.json", "v/11.21.0/index.json", GLB], entry),
        }
        self.server = self.enterContext(cloud.AssetServer(("127.0.0.1", 0), self.index, 2))
        thread = Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
        thread.start()
        self.addCleanup(self.server.shutdown)
        self.calls = []
        self.headers = {}
        self.body = BODY
        self.enterContext(patch.object(cloud, "open_cloud", self.upstream))

    def install(self):
        new = self.index.with_suffix(".new")
        new.write_text(json.dumps(self.config), encoding="utf-8")
        new.replace(self.index)

    @contextmanager
    def upstream(self, share, path, *, method="GET", byte_range=None):
        self.calls.append((share, path, method, byte_range))
        status = 200
        data = self.body
        headers = {"Content-Length": str(len(data))}
        if byte_range:
            first, last = byte_range
            status = 206
            data = data[first:last + 1]
            headers = {"Content-Length": str(len(data)), "Content-Range": f"bytes {first}-{last}/{len(self.body)}"}
        with Response(data if method == "GET" else b"", status, headers | self.headers) as response:
            yield response

    def request(self, path, method="GET", **headers):
        connection = HTTPConnection(*self.server.server_address, timeout=3)
        try:
            connection.request(method, path, headers=headers)
            response = connection.getresponse()
            return response.status, dict(response.getheaders()), response.read()
        finally:
            connection.close()

    def test_cloud_only_routes_and_reload(self):
        self.assertEqual(self.request("/index.json")[0], 503)
        self.install()
        for path in ("/index.json", "/v/11.21.0/index.json", "/versions.json"):
            status, headers, body = self.request(path)
            self.assertEqual((status, body), (200, BODY))
            self.assertEqual(headers["Content-Type"], "application/json")
        self.assertEqual([call[1] for call in self.calls], ["v/11.21.0/index.json"] * 2 + ["versions.json"])

        self.config["share"] = "abcdef0123456789abcd"
        self.install()
        self.assertEqual(self.request("/index.json")[0], 200)
        self.assertEqual(self.calls[-1][0], self.config["share"])
        self.assertEqual(self.request("/v/other/index.json")[0], 404)
        self.assertEqual(self.request("/v/11.21.0/%2E%2E/index.json")[0], 404)
        self.assertEqual(self.request("/private.txt")[0], 404)
        self.assertEqual(len(self.calls), 4)

        self.config["share"] = "invalid"
        self.install()
        self.assertEqual(self.request("/index.json")[0], 503)
        self.assertEqual(len(self.calls), 4)

    def test_small_origin_serves_pinned_objects_and_leaves_models_on_cloud(self):
        self.config["files"]["v/11.21.0/game.pb"] = self.config["files"]["versions.json"]
        self.install()
        self.server.small_origin = cloud.SmallAssetOrigin(self.index.parent)
        with patch.object(self.server.small_origin, "packed_object", return_value=gzip.compress(BODY)):
            status, headers, encoded = self.request("/versions.json", **{"Accept-Encoding": "gzip"})
            self.assertEqual(status, 200)
            self.assertEqual(headers["X-Wotb-Asset-Source"], "ali-small")
            self.assertEqual(headers["Content-Encoding"], "gzip")
            self.assertEqual(gzip.decompress(encoded), BODY)
            status, metadata, body = self.request("/versions.json", "HEAD", **{"Accept-Encoding": "gzip"})
            self.assertEqual((status, metadata["Content-Length"], body), (200, str(len(encoded)), b""))
            status, headers, data = self.request("/game.pb", Range="bytes=1-3")
            self.assertEqual((status, headers["Content-Range"], data), (206, "bytes 1-3/10", BODY[1:4]))
            status, headers, data = self.request("/versions.json", **{"Accept-Encoding": "gzip;q=0"})
            self.assertEqual((status, data), (200, BODY))
            self.assertNotIn("Content-Encoding", headers)
            self.assertEqual(self.calls, [])
            self.assertEqual(self.request("/glb/asset%20name.glb")[0], 200)
            self.assertEqual([call[1] for call in self.calls], [GLB])

    def test_small_origin_rejects_same_length_mismatch(self):
        self.install()
        self.server.small_origin = cloud.SmallAssetOrigin(self.index.parent)
        with patch.object(self.server.small_origin, "packed_object", return_value=gzip.compress(b"X" * len(BODY))):
            self.assertEqual(self.request("/versions.json")[0], 502)
        self.assertEqual(self.calls, [])

    def test_large_indexes_have_a_separate_bounded_pool(self):
        data = b"X" * (18 * 1024 * 1024)
        self.config["files"]["v/11.21.0/attachments/index.json"] = {
            "bytes": len(data), "sha256": sha256(data).hexdigest()}
        self.install()
        self.server.small_origin = cloud.SmallAssetOrigin(self.index.parent)
        with patch.object(self.server.small_origin, "packed_object", return_value=gzip.compress(data)):
            with self.server.index_slots, self.server.index_slots:
                self.assertEqual(self.request("/attachments/index.json")[0], 503)
            status, headers, body = self.request("/attachments/index.json", Range="bytes=0-2")
            self.assertEqual((status, headers["X-Wotb-Asset-Source"], body), (206, "ali-small", b"XXX"))
            self.assertEqual(self.calls, [])

    def test_images_have_an_independent_budget_from_required_metadata(self):
        image = b"tank"
        large = b"[" + b" " * cloud.PROBE_LIMIT + b"]"
        prefix = "v/11.21.0/"
        files = {
            prefix + "tank_images/1.webp": {"bytes": len(image), "sha256": sha256(image).hexdigest()},
            prefix + "index.json": {"bytes": len(BODY), "sha256": sha256(BODY).hexdigest()},
            prefix + "attachments/index.json": {"bytes": len(large), "sha256": sha256(large).hexdigest()},
        }
        snapshot = Mock()
        snapshot.read.return_value = {
            "default": "11.21.0", "web_prefix": prefix, "local_images": True, "aliases": {}, "files": files,
        }
        self.server.snapshot = snapshot
        self.server.small_origin = Mock()

        def read(entry):
            if entry is files[prefix + "tank_images/1.webp"]:
                body = image
            elif entry is files[prefix + "index.json"]:
                body = BODY
            else:
                body = large
            return gzip.compress(body), body

        self.server.small_origin.read.side_effect = read
        image_path = "/v/11.21.0/tank_images/1.webp"
        metadata_path = "/v/11.21.0/index.json"
        large_path = "/v/11.21.0/attachments/index.json"
        # Saturated optional images must not take the budget required metadata uses.
        with self.server.image_slots, self.server.image_slots:
            self.assertEqual(self.request(image_path)[0], 503)
            status, headers, body = self.request(metadata_path)
            self.assertEqual((status, headers["X-Wotb-Asset-Source"], body), (200, "ali-small", BODY))
            status, headers, body = self.request(large_path)
            self.assertEqual((status, headers["X-Wotb-Asset-Source"], body), (200, "ali-small", large))
        # Saturated metadata budgets must not take the optional image budget.
        with self.server.small_slots, self.server.small_slots, self.server.index_slots, self.server.index_slots:
            self.assertEqual(self.request(metadata_path)[0], 503)
            self.assertEqual(self.request(large_path)[0], 503)
            status, headers, body = self.request(image_path)
            self.assertEqual((status, headers["Content-Type"], body), (200, "image/webp", image))

    def test_small_budget_and_bad_gzip(self):
        origin = cloud.SmallAssetOrigin(self.index.parent)
        with self.assertRaises(ValueError):
            origin.read({"bytes": cloud.SMALL_LIMIT + 1})
        with patch.object(origin, "packed_object", return_value=b"not gzip"), self.assertRaises(ValueError):
            origin.read(self.config["files"]["versions.json"])

    def test_limits_and_upstream_failures(self):
        self.install()
        self.server.small_origin = cloud.SmallAssetOrigin(self.index.parent)
        with self.server.small_slots, self.server.small_slots:
            self.assertEqual(self.request("/index.json")[0], 503)
        with self.server.slots, self.server.slots:
            self.assertEqual(self.request("/glb/asset%20name.glb")[0], 503)
        with patch.object(self.server.small_origin, "read", side_effect=TimeoutError):
            self.assertEqual(self.request("/index.json")[0], 502)
        self.headers["Content-Type"] = "text/html"
        status, headers, body = self.request("/glb/asset%20name.glb")
        self.assertEqual((status, headers["Cache-Control"], body), (502, "no-store", b""))

    def test_range_and_conditions(self):
        self.install()
        path = "/v/11.21.0/glb/asset%20name.glb"
        status, headers, body = self.request(path, "HEAD")
        self.assertEqual((status, body), (200, b""))
        self.assertEqual(headers["Content-Length"], "10")
        self.assertEqual(headers["Content-Type"], "model/gltf-binary")
        etag = headers["ETag"]
        for value, expected, content_range in [
            ("bytes=2-5", b"2345", "bytes 2-5/10"),
            ("bytes=-3", b"789", "bytes 7-9/10"),
            ("bytes=8-", b"89", "bytes 8-9/10"),
        ]:
            status, headers, body = self.request(path, Range=value)
            self.assertEqual((status, body), (206, expected))
            self.assertEqual(headers["Content-Range"], content_range)
            self.assertEqual(headers["ETag"], etag)
        status, headers, body = self.request(path, Range="bytes=10-")
        self.assertEqual((status, body), (416, b""))
        self.assertEqual(headers["Content-Range"], "bytes */10")
        self.assertEqual(self.request(path, **{"If-None-Match": f'W/{etag}, "old" '})[0], 304)
        self.assertEqual(len(self.calls), 4)
        self.assertEqual(self.request(path, **{"Range": "bytes=0-1", "If-Range": '"stale"'})[::2], (200, BODY))

    def test_activation_keeps_previous_snapshot_on_same_size_corruption(self):
        self.install()
        previous = self.index.read_bytes()
        self.body = b"X" + BODY[1:]
        with self.assertRaises(ValueError):
            cloud.activate(self.index, "abcdef0123456789abcd", self.index, 1, self.index.parent)
        self.assertEqual(self.index.read_bytes(), previous)
        self.body = BODY
        origin = cloud.SmallAssetOrigin(self.index.parent)
        key = sha256(BODY).hexdigest()
        (origin.root / key[:2]).mkdir(parents=True)
        obj = origin.root / key[:2] / (key + ".gz")
        obj.write_bytes(gzip.compress(b"X" * len(BODY)))
        with self.assertRaises(ValueError):
            cloud.activate(self.index, "abcdef0123456789abcd", self.index, 1, self.index.parent)
        self.assertEqual(self.index.read_bytes(), previous)
        obj.write_bytes(gzip.compress(BODY))
        cloud.activate(self.index, "abcdef0123456789abcd", self.index, 1, self.index.parent)
        self.assertEqual(self.request("/index.json")[0], 200)
        self.assertEqual(self.calls[-1][0], "abcdef0123456789abcd")

    def test_content_addressed_routes_share_one_body_and_keep_legacy_paths(self):
        self.config["schema"] = 2
        self.config["aliases"] = {"11.20.0": "11.21.0"}
        identity = self.config["files"][GLB]
        self.config["files"]["diffs/index.json"] = identity
        self.install()
        for path in ("/index.json", "/v/11.20.0/index.json", "/versions.json", "/diffs/index.json"):
            self.assertEqual(self.request(path)[::2], (200, BODY))
        digest = identity["sha256"]
        self.assertEqual({call[1] for call in self.calls}, {f"objects/{digest[:2]}/{digest}"})
        self.assertEqual(self.request(f"/objects/{digest[:2]}/{digest}")[0], 404)
        self.calls.clear()
        cloud.verify(cloud.load_index(self.index), 1)
        self.assertEqual(len(self.calls), 1)

    def test_cloud_mismatched_range_fails_before_sending_body(self):
        self.install()
        self.headers["Content-Range"] = "bytes 0-1/11"
        self.assertEqual(self.request("/index.json", Range="bytes=0-1")[::2], (502, b""))


class CloudRedirectTest(unittest.TestCase):
    def test_real_request_shape_and_redirect_validation(self):
        from unittest.mock import Mock

        connection = Mock()
        target = f"https://{cloud.HOST}/seafhttp/files/secret/asset%20name.glb?op=download"
        connection.getresponse.side_effect = [
            Response(b"", 302, {"Location": target}),
            Response(b"01", 206, {"Content-Range": "bytes 0-1/10", "Content-Length": "2"}),
        ]
        with patch.object(cloud, "HTTPSConnection", return_value=connection):
            with cloud.open_cloud(SHARE, GLB, byte_range=(0, 1)) as response:
                self.assertEqual(cloud.response_size(response, len(BODY), (0, 1)), 2)
            first, second = connection.request.call_args_list
            self.assertEqual(first.args, ("GET", f"/d/{SHARE}/files/?p=%2Fv%2F11.21.0%2Fglb%2Fasset+name.glb&dl=1"))
            self.assertEqual(second.args, ("GET", "/seafhttp/files/secret/asset%20name.glb?op=download"))
            self.assertEqual(second.kwargs["headers"]["Range"], "bytes=0-1")

        connection.reset_mock()
        connection.getresponse.side_effect = [Response(b"", 302, {"Location": target.replace(cloud.HOST, "example.invalid")})]
        with patch.object(cloud, "HTTPSConnection", return_value=connection):
            with self.assertRaises(ValueError), cloud.open_cloud(SHARE, GLB):
                pass
        self.assertEqual(connection.request.call_count, 1)


if __name__ == "__main__":
    unittest.main()
