"""Exercise the real publisher, gateway and Caddy with two releases under the same ID."""

from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, HTTPServer
import gzip
import io
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
from threading import Barrier, Lock, Thread
import time
import unittest
from unittest.mock import Mock, patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import cloud_assets as cloud
import web_view as web

HERE = Path(__file__).resolve().parent
MODEL = b"glTF0123456789"
PREV_MODEL = b"glTFprevious9876"
LARGE = b"[" + b" " * cloud.PROBE_LIMIT + b"]"


def raw(data):
    return json.dumps(data).encode()


def entry(body):
    return {"bytes": len(body), "sha256": web.digest(body)}


def fixture(root, private):
    private.mkdir()
    key = "supertest"
    files = {"index.json": b"{}", "bases.json": b"[1]", "model.glb": MODEL, "attachments/index.json": LARGE}
    files.update({"tank_images/1.webp": b"tank", "cover/a.webp": b"map", "ui/sub/a.webp": b"icon"})
    manifest = raw({"version": 1, "data_version": {"game_version": "test"},
                    "files": [dict(path=k, **entry(v)) for k, v in files.items()]})
    row = dict(status="active", release="frozen", game_version="test", variant="preview", tank_count=1,
               generated="now", label="Test", content_digest="sha256:" + "a"*64, manifest_sha256=web.digest(manifest))
    stamp = raw(dict(row, dataset_id=key, schema=1))
    files.update({"version.json": stamp, "manifest.json": manifest})
    bodies = {f"v/{key}/{path}": body for path, body in files.items()}
    bodies["versions.json"] = raw(dict(schema=1, default=key, datasets=[dict(row, id=key)]))
    for path, body in bodies.items():
        if path.endswith((".json", ".webp")):
            sha = web.digest(body)
            directory = root / "diffs/input-objects/v1" / sha[:2]
            directory.mkdir(parents=True, exist_ok=True)
            (directory / (sha + ".gz")).write_bytes(gzip.compress(body))
    index = private / "index.json"
    index.write_bytes(raw(dict(schema=2, default=key, share="a"*20,
                               files={k: entry(v) for k, v in bodies.items()})))
    index.with_suffix(".sha256").write_text(web.checksum(index))
    pin = private / "g1.env"
    pin.write_text(f"""WEB_DATASET={key}
WEB_RELEASE=frozen
WEB_LABEL=Preview
WEB_MANIFEST_SHA256={web.digest(manifest)}
WEB_VERSION_SHA256={web.digest(stamp)}
WEB_CONTENT_DIGEST={row['content_digest']}
WEB_SMALL_PROBE=bases.json
WEB_INDEX_PROBE=attachments/index.json
WEB_BINARY_PROBE=model.glb
""")
    return index, pin


def extra_fixture(root, private, key="previous", release="frozen-previous", generation="g1"):
    files = {"index.json": b"{}", "bases.json": b"[2]", "model.glb": PREV_MODEL,
             "attachments/index.json": LARGE, "tank_images/1.webp": b"tank2"}
    manifest = raw({"version": 1, "data_version": {"game_version": "test"},
                    "files": [dict(path=k, **entry(v)) for k, v in files.items()]})
    row = dict(status="active", release=release, game_version="test", variant="preview", tank_count=1,
               generated="now", label="Previous", content_digest="sha256:" + "e"*64,
               manifest_sha256=web.digest(manifest))
    stamp = raw(dict(row, dataset_id=key, schema=1))
    files.update({"version.json": stamp, "manifest.json": manifest})
    bodies = {f"v/{key}/{path}": body for path, body in files.items()}
    bodies["versions.json"] = raw(dict(schema=1, default=key, datasets=[dict(row, id=key)]))
    for path, body in bodies.items():
        if path.endswith((".json", ".webp")):
            sha = web.digest(body)
            directory = root / "diffs/input-objects/v1" / sha[:2]
            directory.mkdir(parents=True, exist_ok=True)
            (directory / (sha + ".gz")).write_bytes(gzip.compress(body))
    index = private / "previous/index.json"
    index.parent.mkdir(parents=True)
    index.write_bytes(raw(dict(schema=2, default=key, share="a"*20,
                               files={k: entry(v) for k, v in bodies.items()})))
    index.with_suffix(".sha256").write_text(web.checksum(index))
    pin = private / f"{generation}.d/previous.env"
    pin.parent.mkdir(parents=True)
    pin.write_text(f"""WEB_DATASET={key}
WEB_RELEASE={release}
WEB_LABEL=Previous
WEB_MANIFEST_SHA256={web.digest(manifest)}
WEB_VERSION_SHA256={web.digest(stamp)}
WEB_CONTENT_DIGEST={row['content_digest']}
WEB_IMAGE_PROBE=tank_images/1.webp
WEB_SMALL_PROBE=bases.json
WEB_INDEX_PROBE=attachments/index.json
WEB_BINARY_PROBE=model.glb
""")
    return index, pin, row


class ReadinessTest(unittest.TestCase):
    def run_checks(self, *, broken=None, mismatch=False):
        # Three independent releases. Each Web manifest must be followed
        # by the corresponding native read on the same, isolated client.
        keys = ["one", "two", "three"]
        rows = [dict(id=key, label=key, release=key, status="active",
                     content_digest="sha256:" + "a"*64, manifest_sha256="b"*64)
                for key in ["stable", *keys]]
        catalog = raw(dict(schema=1, default="stable", datasets=rows))
        barrier = Barrier(len(keys), timeout=5)
        calls = {key: [] for key in keys}
        clients = {}
        lock = Lock()
        locks = []

        def reader(direct, index_lock):
            self.assertTrue(direct)
            with lock:
                locks.append(index_lock)
            return lambda url: catalog, object()

        def probe(get, client, url, pin, row, *, binary_url=None, indexed=False):
            key = pin["WEB_DATASET"]
            self.assertEqual(row["id"], key)
            self.assertTrue(url.endswith(f"/v/{key}/"))
            calls[key].append(indexed)
            if indexed:
                self.assertEqual(binary_url, f"{web.DIRECT}/v/{key}/")
                with lock:
                    clients[key] = client
                barrier.wait()
            else:
                self.assertIs(clients[key], client)
                if key == broken:
                    if mismatch:
                        return {"bad": True}
                    raise TimeoutError("native probe")
            return {key: True}

        with patch.object(web, "probe_reader", side_effect=reader), patch.object(web, "check_default") as default, \
                patch.object(web, "probe_binding", side_effect=probe):
            result = web.readiness(web.DIRECT, [{"WEB_DATASET": key} for key in keys])
        default.assert_called_once()
        self.assertEqual(len(set(clients.values())), len(keys))
        self.assertEqual(len(set(locks)), 1)
        self.assertEqual(calls, {key: [True, False] for key in keys})
        self.assertEqual(result["bindings"], {key: key for key in keys})

    def test_independent_direct_checks_overlap_and_propagate_later_failures(self):
        self.run_checks()
        with self.assertRaisesRegex(TimeoutError, "native probe"):
            self.run_checks(broken="two")
        with self.assertRaisesRegex(ValueError, "native manifest differs"):
            self.run_checks(broken="three", mismatch=True)

    def test_large_index_slot_spans_open_and_read_and_is_released_on_error(self):
        lock = Lock()
        get, client = web.probe_reader(True, lock)
        index = entry(LARGE)

        def open_stream(req, timeout):
            self.assertTrue(lock.locked())
            stream = io.BytesIO(LARGE)
            stream.status = 200
            stream.headers = {"Access-Control-Allow-Origin": web.SITE}
            return stream

        verify_stream = web.verify_index_stream

        def locked_read(stream, item):
            self.assertTrue(lock.locked())
            return verify_stream(stream, item)

        with patch.object(client, "open", side_effect=open_stream), \
                patch.object(web, "verify_index_stream", side_effect=locked_read) as verify:
            with self.assertRaisesRegex(ValueError, "wrong index"):
                get(web.DIRECT, index=dict(index, sha256="a"*64))
            self.assertFalse(lock.locked())
            get(web.DIRECT, index=index)
            self.assertEqual(verify.call_count, 2)
            self.assertFalse(lock.locked())


class WebTest(unittest.TestCase):
    def setUp(self):
        tmp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.root = tmp / "assets"
        self.index, self.pin = fixture(self.root, tmp / "private")
        self.conf = web.binding(self.pin.read_bytes())
        self.out = self.root / "web-views/g1/versions.json"
        self.local = self.root / "versions.json"
        stable = dict(id="stable", release="stable", label="Stable", status="active",
                      manifest_sha256="b"*64, content_digest="sha256:" + "c"*64)
        self.catalog = dict(schema=1, default="stable", datasets=[stable, dict(stable, id="supertest", release="old")])
        self.local.write_bytes(raw(self.catalog))
        self.expected = f"absent,absent,{web.checksum(self.pin)},{web.checksum(self.index)}"
        web.publish(self.root, self.index, self.pin, self.expected, "absent")

    def test_direct_catalog_checks_all_bindings_but_allows_display_labels(self):
        ref = json.loads(self.out.read_bytes())
        candidate = json.loads(self.out.read_bytes())
        candidate["datasets"].reverse()
        candidate["datasets"][0]["label"] = "Cloud"
        web.check_direct_catalog(candidate, ref)
        for change in (dict(default="supertest"), dict(datasets=candidate["datasets"][1:])):
            with self.assertRaises(ValueError):
                web.check_direct_catalog(candidate | change, ref)
        for name in (*web.IDENTITY, "status"):
            bad = json.loads(self.out.read_bytes())
            bad["datasets"][1][name] = "deprecated"
            with self.assertRaises(ValueError):
                web.check_direct_catalog(bad, ref)

    def test_direct_default_requires_real_root_and_versioned_objects(self):
        url = web.DIRECT + "/v/stable/"
        model = "glb/1/collision.glb"
        manifest = raw({"version": 1, "data_version": {"game_version": "stable"}, "files": [
            dict(path="index.json", **entry(b"{}")), dict(path=model, **entry(MODEL)),
            dict(path="tank_images/1.webp", **entry(b"tank"))]})
        row = dict(self.catalog["datasets"][0], manifest_sha256=web.digest(manifest))
        stamp = raw(dict(row, dataset_id="stable", game_version="stable"))
        files = {web.DIRECT + "/version.json": stamp, url + "version.json": stamp,
                 url + "manifest.json": manifest, url + "index.json": b"{}", web.DIRECT + "/index.json": b"{}"}
        for prefix in (web.FALLBACK + "/", web.FALLBACK + "/v/stable/"):
            files.update({prefix + "version.json": stamp, prefix + "index.json": b"{}",
                          prefix + "tank_images/1.webp": b"tank"})
        with patch.object(web, "direct_model") as download:
            web.check_default(files.__getitem__, None, web.DIRECT, row)
            download.assert_called_once_with(None, url + model, entry(MODEL))
            for path in files:
                with self.subTest(missing=path), self.assertRaises(KeyError):
                    web.check_default({k: v for k, v in files.items() if k != path}.__getitem__, None, web.DIRECT, row)
            for path in (web.DIRECT + "/version.json", url + "version.json", url + "index.json"):
                bad = files | {path: raw(dict(row, dataset_id="supertest"))}
                with self.subTest(wrong=path), self.assertRaises(ValueError):
                    web.check_default(bad.__getitem__, None, web.DIRECT, row)

    def test_direct_download_and_gateway_range(self):
        url = web.DIRECT + "/v/supertest/model.glb"
        body = b"glTF" + bytes(range(32))
        item = entry(body)
        target = "https://" + cloud.HOST + "/seafhttp/files/test-id/" + item["sha256"]
        cors = {"Access-Control-Allow-Origin": web.SITE}

        def reply(status, data, headers):
            result = io.BytesIO(data)
            result.status = status
            result.headers = headers
            return result

        def run(location=target, model=body, origin="*", prefix=body[:16], code=302):
            first = HTTPError(url, code, "redirect", {
                **cors, "Location": location, "Content-Length": "0",
                "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
            }, io.BytesIO())
            client = Mock()
            client.open.side_effect = [
                first, reply(200, model, {"Access-Control-Allow-Origin": origin}),
                reply(206, prefix, {**cors, "Content-Range": f"bytes 0-15/{len(body)}"}),
            ]
            web.direct_model(client, url, item)
            requests = [c.args[0] for c in client.open.call_args_list]
            self.assertEqual([r.full_url for r in requests], [url, target, url])
            self.assertEqual([r.get_header("Range") for r in requests], [None, None, "bytes=0-15"])

        run()
        for bad in (dict(location=target.replace("https:", "http:")),
                    dict(location=target.replace(cloud.HOST, cloud.HOST + ".invalid")),
                    dict(location=target[:-1]), dict(code=307), dict(origin="null"),
                    dict(model=body[::-1]), dict(prefix=b"")):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                run(**bad)
        client = Mock()
        client.open.return_value = reply(200, body, cors)
        with self.assertRaisesRegex(ValueError, "expected direct"):
            web.direct_model(client, url, item)

    def test_generations_do_not_replace_each_other(self):
        original = self.out.read_bytes()
        next_pin = self.pin.with_name("g2.env")
        next_pin.write_bytes(self.pin.read_bytes())
        web.publish(self.root, self.index, next_pin, self.expected, "absent")
        target = self.root / "web-views/g2/versions.json"
        self.assertEqual(target.read_bytes(), original)
        next_pin.write_bytes(next_pin.read_bytes().replace(b"WEB_RELEASE=frozen", b"WEB_RELEASE=other"))
        with self.assertRaisesRegex(ValueError, "generation already bound"):
            web.publish(self.root, self.index, next_pin, "", "")
        self.assertEqual(target.read_bytes(), original)
        self.assertEqual(self.out.read_bytes(), original)

    def test_reject_conflicts_and_stale_activation(self):
        original = self.out.read_bytes()
        for change in (dict(default="supertest"), dict(datasets=self.catalog["datasets"] * 2)):
            self.local.write_bytes(raw(self.catalog | change))
            with self.assertRaises(ValueError):
                web.publish(self.root, self.index, self.pin, "", "")
        self.local.write_bytes(raw(self.catalog))
        with self.assertRaisesRegex(ValueError, "stale"):
            web.publish(self.root, self.index, self.pin, self.expected, "")
        snapshot = json.loads(self.index.read_bytes())
        snapshot["files"]["v/supertest/model.glb"]["sha256"] = "d"*64
        self.index.write_bytes(raw(snapshot))
        self.index.with_suffix(".sha256").write_text(web.checksum(self.index))
        with self.assertRaisesRegex(ValueError, "differs"):
            web.publish(self.root, self.index, self.pin, "", "")
        self.assertEqual(original, self.out.read_bytes())

    def test_live_extra_matching_local_catalog_cannot_change_release(self):
        private = self.index.parent
        extra_index, extra_pin, _ = extra_fixture(self.root, private)
        objects = web.SmallAssetOrigin(self.root)
        row = web.FrozenSnapshot(extra_index, objects, web.binding(extra_pin.read_bytes())).read()["row"]
        self.local.write_bytes(raw(web.project(self.catalog, row)))
        web.publish(self.root, self.index, self.pin, "", "")
        marker = self.out.parent / "bindings/previous"
        self.assertTrue(marker.is_file())
        original, activation = self.out.read_bytes(), marker.read_bytes()
        replacement = private / "replacement"
        next_index, next_pin, _ = extra_fixture(self.root, replacement, release="next")
        extra_index.write_bytes(next_index.read_bytes())
        extra_index.with_suffix(".sha256").write_text(web.checksum(extra_index))
        extra_pin.write_bytes(next_pin.read_bytes())
        with self.assertRaisesRegex(ValueError, "generation already bound"):
            web.publish(self.root, self.index, self.pin, "", "")
        self.assertEqual(self.out.read_bytes(), original)
        self.assertEqual(marker.read_bytes(), activation)

    def test_gateway_refuses_restarted_extra_with_unpublished_identity(self):
        private = self.index.parent
        index, pin, _ = extra_fixture(self.root, private)
        objects = web.SmallAssetOrigin(self.root)
        gateway = web.serve_snapshot(self.root, self.pin, self.index, objects)
        self.assertIn("v/previous/", gateway.read()["failed_prefixes"])

        web.publish(self.root, self.index, self.pin, "", "")
        self.assertEqual(gateway.read()["rows"]["previous"]["release"], "frozen-previous")
        current_index, current_pin = index.read_bytes(), pin.read_bytes()

        next_index, next_pin, _ = extra_fixture(self.root, private / "replacement", release="next")
        index.write_bytes(next_index.read_bytes())
        index.with_suffix(".sha256").write_text(web.checksum(index))
        pin.write_bytes(next_pin.read_bytes())
        restarted = web.serve_snapshot(self.root, self.pin, self.index, objects)
        view = restarted.read()
        self.assertNotIn("previous", view["rows"])
        self.assertNotIn("v/previous/model.glb", view["files"])
        self.assertIn("v/previous/", view["failed_prefixes"])
        self.assertEqual(view["rows"]["supertest"]["release"], "frozen")

        index.write_bytes(current_index)
        index.with_suffix(".sha256").write_text(web.checksum(index))
        pin.write_bytes(current_pin)
        recovered = web.serve_snapshot(self.root, self.pin, self.index, objects).read()
        self.assertEqual(recovered["rows"]["previous"]["release"], "frozen-previous")
        self.assertNotIn("v/previous/", recovered["failed_prefixes"])

    def test_rollback_cannot_retain_a_different_or_revoked_binding(self):
        self.index.unlink()
        published = json.loads(self.out.read_bytes())
        for change in (dict(release="old"), dict(status="revoked"), dict(manifest_sha256="d"*64)):
            candidate = web.project(published, web.entries(published)["supertest"] | change)
            self.out.write_bytes(raw(candidate))
            with self.assertRaises(ValueError):
                web.publish(self.root, self.index, self.pin, "", "", rollback_default="stable")
            self.assertEqual(self.out.read_bytes(), raw(candidate))

    def test_extra_binding_publish_snapshot_and_routes(self):
        tmp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        root, private = tmp / "assets", tmp / "private"
        index, pin = fixture(root, private)
        stable = dict(id="stable", release="stable", label="Stable", status="active",
                      manifest_sha256="b"*64, content_digest="sha256:" + "c"*64)
        catalog = dict(schema=1, default="stable", datasets=[
            stable, dict(stable, id="supertest", release="old"),
            dict(stable, id="previous", release="old-previous", label="Previous")])
        local = root / "versions.json"
        local.write_bytes(raw(catalog))
        g2pin = private / "g2.env"
        g2pin.write_bytes(pin.read_bytes())
        g2out = root / "web-views/g2/versions.json"
        web.publish(root, index, g2pin, f"absent,absent,{web.checksum(g2pin)},{web.checksum(index)}", "absent")
        old_view = g2out.read_bytes()
        old_rows = web.entries(json.loads(old_view))
        self.assertEqual((old_rows["supertest"]["release"], old_rows["previous"]["release"]),
                         ("frozen", "old-previous"))
        marker = root / "web-views/g2/bindings/previous"
        self.assertFalse(marker.exists())
        extra_index, extra_pin, _ = extra_fixture(root, private, generation="g2")
        g2pin.write_text(g2pin.read_text() + "WEB_PREVIOUS_DATASET=previous\n"
                         "WEB_PREVIOUS_ACTIVATION=/web-views/g2/bindings/previous\n")
        definitions = [(web.binding(g2pin.read_bytes()), index),
                       (web.binding(extra_pin.read_bytes()), extra_index)]
        local_old = root / "datasets/previous/model.glb"
        local_old.parent.mkdir(parents=True, exist_ok=True)
        local_old.write_bytes(b"local-old")

        gateway = self.enterContext(cloud.AssetServer(("127.0.0.1", 0), index, 2))
        gateway.small_origin = web.SmallAssetOrigin(root)
        gateway.snapshot = web.MultiFrozenSnapshot(definitions, gateway.small_origin)
        Thread(target=gateway.serve_forever, daemon=True).start()
        self.addCleanup(gateway.shutdown)

        @contextmanager
        def upstream(share, path, *, method, byte_range):
            sha = path.rsplit("/", 1)[-1]
            data = {web.digest(MODEL): MODEL, web.digest(PREV_MODEL): PREV_MODEL}[sha]
            headers = {}
            size = len(data)
            body = data
            if byte_range:
                start, end = byte_range
                body = data[start:end + 1]
                headers["Content-Range"] = f"bytes {start}-{end}/{size}"
            response = io.BytesIO(body)
            response.status = 206 if byte_range else 200
            headers["Content-Length"] = str(len(body))
            response.getheader = headers.get
            yield response

        def get(path):
            connection = socket.create_connection(("127.0.0.1", gateway.server_port), timeout=4)
            try:
                connection.sendall(f"GET {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n".encode())
                chunks = []
                while block := connection.recv(65536):
                    chunks.append(block)
            finally:
                connection.close()
            head, _, body = b"".join(chunks).partition(b"\r\n\r\n")
            lines = head.decode().split("\r\n")
            status = int(lines[0].split()[1])
            headers = {line.split(":", 1)[0].lower(): line.split(":", 1)[1].strip()
                       for line in lines[1:] if ":" in line}
            return status, headers, body

        with patch.object(cloud, "open_cloud", upstream):
            with socket.socket() as sock:
                sock.bind(("127.0.0.1", 0))
                origin = f"http://127.0.0.1:{sock.getsockname()[1]}"
            config = root / "Caddyfile"
            config.write_text((HERE.parent / "Caddyfile").read_text()
                              .replace("assets.wotbtools.com {", origin + " {")
                              .replace("/srv/wotb-assets", root.as_posix())
                              .replace("{args[1]}:8136", "{args[1]}")
                              .replace("cloud-assets-g2:8136", "127.0.0.1:" + str(gateway.server_port))
                              .replace("import web_view g1 cloud-assets", "import web_view g1 127.0.0.1:" + str(gateway.server_port))
                              .replace("import web_view g2 cloud-assets-g2", "import web_view g2 127.0.0.1:" + str(gateway.server_port)))
            proc = subprocess.Popen(
                [os.environ["CADDY"], "run", "--config", str(config)],
                env={**os.environ, "WEB_DATASET": "supertest", "WEB_RELEASE": "frozen",
                     "WEB_LABEL": "Preview", "WEB_PREVIOUS_DATASET": "previous",
                     "WEB_PREVIOUS_ACTIVATION": "/web-views/g2/bindings/previous",
                     "HOME": str(root.parent)},
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            self.addCleanup(proc.wait, 5)
            self.addCleanup(proc.terminate)

            def caddy_get(path):
                try:
                    with urlopen(origin + path, timeout=4) as res:
                        return res.status, res.read()
                except HTTPError as error:
                    with error:
                        return error.code, error.read()

            for _ in range(100):
                if proc.poll() is not None:
                    self.fail("Caddy exited")
                try:
                    if caddy_get("/web/g2/versions.json") != (200, old_view):
                        time.sleep(.05)
                        continue
                    break
                except OSError:
                    time.sleep(.05)
            else:
                self.fail("Caddy did not start")
            # Old projection + new unprojected binding config: both routes keep local old.
            self.assertEqual(caddy_get("/versions.json"), (200, old_view))
            self.assertEqual(caddy_get("/web/g2/versions.json"), (200, old_view))
            self.assertEqual(caddy_get("/v/previous/model.glb"), (200, b"local-old"))
            self.assertEqual(caddy_get("/web/g2/v/previous/model.glb"), (200, b"local-old"))

            before = web.checksum(g2out)
            expected = (f"local,{before},{web.checksum(g2pin)},{web.checksum(index)},"
                        f"{web.checksum(extra_pin)},{web.checksum(extra_index)}")
            with self.assertRaisesRegex(ValueError, "stale"):
                web.publish(root, index, g2pin,
                            f"local,{before},{web.checksum(g2pin)},{web.checksum(index)}", "local")
            self.assertEqual(web.checksum(g2out), before)
            self.assertFalse(marker.exists())
            self.assertEqual(caddy_get("/v/previous/model.glb"), (200, b"local-old"))
            # A crash before the single current-symlink switch keeps the old catalog and routes.
            real_activate = web.activate_state
            with patch.object(web, "activate_state", side_effect=RuntimeError("crash before switch")):
                with self.assertRaisesRegex(RuntimeError, "before switch"):
                    web.publish(root, index, g2pin, expected, "local")
            self.assertEqual(caddy_get("/versions.json"), (200, old_view))
            self.assertFalse(marker.exists())
            self.assertEqual(caddy_get("/v/previous/model.glb"), (200, b"local-old"))
            # A crash after the atomic switch already exposes the matching catalog and marker.
            def switch_then_crash(out, state_id):
                real_activate(out, state_id)
                raise RuntimeError("crash after switch")
            with patch.object(web, "activate_state", side_effect=switch_then_crash):
                with self.assertRaisesRegex(RuntimeError, "after switch"):
                    web.publish(root, index, g2pin, expected, "local")
            rows = web.entries(json.loads(g2out.read_bytes()))
            self.assertEqual((rows["supertest"]["release"], rows["previous"]["release"]),
                             ("frozen", "frozen-previous"))
            self.assertEqual(rows["previous"]["label"], "Previous")
            self.assertEqual(json.loads(local.read_bytes()), catalog)
            self.assertTrue(marker.is_file())
            self.assertEqual(json.loads(marker.read_bytes())["release"], "frozen-previous")
            marker_bytes = marker.read_bytes()
            new_view = g2out.read_bytes()
            self.assertEqual(caddy_get("/versions.json"), (200, new_view))
            self.assertEqual(caddy_get("/web/g2/versions.json"), (200, new_view))
            self.assertEqual(caddy_get("/v/previous/model.glb"), (200, PREV_MODEL))
            self.assertEqual(caddy_get("/web/g2/v/previous/model.glb"), (200, PREV_MODEL))
            # Projection and marker readers both resolve through the one atomic current symlink.
            g2_current = root / "web-views/g2/current"
            state_target = os.readlink(g2_current)
            g2_current.unlink()
            self.assertEqual(caddy_get("/v/previous/model.glb"), (200, b"local-old"))
            self.assertEqual(caddy_get("/web/g2/v/previous/model.glb"), (200, b"local-old"))
            self.assertEqual(caddy_get("/web/g2/versions.json")[0], 503)
            fallback = json.loads(caddy_get("/versions.json")[1])
            self.assertEqual(web.entries(fallback)["previous"]["release"], "old-previous")
            g2_current.symlink_to(state_target)
            self.assertEqual(caddy_get("/versions.json"), (200, new_view))
            self.assertEqual(caddy_get("/web/g2/v/previous/model.glb"), (200, PREV_MODEL))

            self.assertEqual(get("/v/supertest/model.glb")[2], MODEL)
            self.assertEqual(get("/v/previous/model.glb")[2], PREV_MODEL)
            status, headers, body = get("/v/previous/tank_images/1.webp")
            self.assertEqual((status, headers.get("x-wotb-asset-source"), body),
                             (200, "ali-small", b"tank2"))
            status, _, body = get("/v/previous/attachments/index.json")
            self.assertEqual((status, body), (200, LARGE))
            self.assertEqual(get("/v/unknown/model.glb")[0], 404)
            snapshot = gateway.snapshot.read()
            self.assertTrue(snapshot["local_images"])
            self.assertEqual(snapshot["image_prefixes"], ["v/previous/"])
            self.assertEqual(snapshot["rows"]["previous"]["release"], "frozen-previous")
            extra_index.with_suffix(".sha256").write_text("0" * 64)
            self.assertEqual(get("/v/supertest/model.glb")[::2], (200, MODEL))
            self.assertEqual(get("/v/previous/model.glb")[0], 503)
            extra_index.with_suffix(".sha256").write_text(web.checksum(extra_index))
            self.assertEqual(get("/v/previous/model.glb")[2], PREV_MODEL)
            # A transient object-read failure is retried even though index metadata is unchanged.
            snapshot_files = json.loads(extra_index.read_bytes())["files"]
            manifest_sha = snapshot_files["v/previous/manifest.json"]["sha256"]
            manifest_obj = gateway.small_origin.root / manifest_sha[:2] / (manifest_sha + ".gz")
            saved_manifest = manifest_obj.read_bytes()
            manifest_obj.unlink()
            stat = extra_index.stat()
            os.utime(extra_index, ns=(stat.st_atime_ns, stat.st_mtime_ns + 1_000_000))
            self.assertEqual(get("/v/previous/model.glb")[0], 503)
            self.assertEqual(get("/v/supertest/model.glb")[::2], (200, MODEL))
            manifest_obj.write_bytes(saved_manifest)
            self.assertEqual(get("/v/previous/model.glb")[2], PREV_MODEL)

        restored = json.loads(raw(catalog))
        for row in restored["datasets"]:
            if row["id"] == "stable":
                row["release"] = "restored"
        local.write_bytes(raw(restored))
        index.unlink()
        extra_index.unlink()
        web.publish(root, index, g2pin, "", "", rollback_default="stable")
        rows = web.entries(json.loads(g2out.read_bytes()))
        self.assertEqual((rows["stable"]["release"], rows["supertest"]["release"],
                          rows["previous"]["release"]),
                         ("restored", "frozen", "frozen-previous"))
        self.assertEqual(marker.read_bytes(), marker_bytes)

    def test_rollback_ignores_unprojected_extra_binding_without_index(self):
        tmp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        root, private = tmp / "assets", tmp / "private"
        index, pin = fixture(root, private)
        stable = dict(id="stable", release="stable", label="Stable", status="active",
                      manifest_sha256="b"*64, content_digest="sha256:" + "c"*64)
        catalog = dict(schema=1, default="stable", datasets=[
            stable, dict(stable, id="supertest", release="old"),
            dict(stable, id="previous", release="old-previous", label="Previous")])
        local = root / "versions.json"
        local.write_bytes(raw(catalog))
        g2pin = private / "g2.env"
        g2pin.write_bytes(pin.read_bytes())
        web.publish(root, index, g2pin, f"absent,absent,{web.checksum(g2pin)},{web.checksum(index)}", "absent")
        g2out = root / "web-views/g2/versions.json"
        marker = root / "web-views/g2/bindings/previous"
        extra_index, extra_pin, _ = extra_fixture(root, private, generation="g2")
        extra_index.unlink()
        g2pin.write_text(g2pin.read_text() + "WEB_PREVIOUS_DATASET=previous\n"
                         "WEB_PREVIOUS_ACTIVATION=/web-views/g2/bindings/previous\n")
        restored = json.loads(raw(catalog))
        for row in restored["datasets"]:
            if row["id"] == "stable":
                row["release"] = "restored"
        local.write_bytes(raw(restored))
        index.unlink()
        web.publish(root, index, g2pin, "", "", rollback_default="stable")
        rows = web.entries(json.loads(g2out.read_bytes()))
        self.assertEqual((rows["stable"]["release"], rows["supertest"]["release"],
                          rows["previous"]["release"]),
                         ("restored", "frozen", "old-previous"))
        self.assertFalse(marker.exists())

    def test_legacy_projection_and_markers_migrate_into_one_state(self):
        tmp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        root = tmp / "assets"
        generation = root / "web-views/g1"
        old_bindings = generation / "bindings"
        old_bindings.mkdir(parents=True)
        legacy = raw(dict(schema=1, default="stable", datasets=[]))
        (generation / "versions.json").write_bytes(legacy)
        (old_bindings / "previous").write_bytes(b"legacy-marker")
        out = generation / "versions.json"
        web.ensure_layout(out)
        self.assertTrue(out.is_symlink())
        self.assertEqual(os.readlink(out), "current/versions.json")
        self.assertEqual(out.read_bytes(), legacy)
        self.assertEqual((generation / "current/bindings/previous").read_bytes(), b"legacy-marker")
        self.assertTrue((old_bindings / "previous").is_symlink())
        self.assertEqual(os.readlink(old_bindings / "previous"), "../current/bindings/previous")
        self.assertEqual((old_bindings / "previous").read_bytes(), b"legacy-marker")
        self.assertEqual(len(list((generation / "states").iterdir())), 1)

    def test_legacy_layout_before_migration_uses_legacy_marker_compatibility(self):
        tmp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        root, private = tmp / "assets", tmp / "private"
        index, pin = fixture(root, private)
        stable = dict(id="stable", release="stable", label="Stable", status="active",
                      manifest_sha256="b"*64, content_digest="sha256:" + "c"*64)
        catalog = dict(schema=1, default="stable", datasets=[
            stable, dict(stable, id="supertest", release="old"),
            dict(stable, id="previous", release="old-previous", label="Previous")])
        local = root / "versions.json"
        local.write_bytes(raw(catalog))
        extra_index, extra_pin, _ = extra_fixture(root, private, generation="g2")
        g2pin = private / "g2.env"
        g2pin.write_text(pin.read_text() + "WEB_PREVIOUS_DATASET=previous\n"
                         "WEB_PREVIOUS_ACTIVATION=/web-views/g2/bindings/previous\n")
        web.publish(root, index, g2pin, f"absent,absent,{web.checksum(g2pin)},{web.checksum(index)},"
                    f"{web.checksum(extra_pin)},{web.checksum(extra_index)}", "absent")
        gen = root / "web-views/g2"
        g2out = gen / "versions.json"
        projection = g2out.read_bytes()
        marker_data = (gen / "current/bindings/previous").read_bytes()
        current_target = os.readlink(gen / "current")
        (gen / "current").unlink()
        g2out.unlink()
        shutil.rmtree(gen / "states")
        g2out.write_bytes(projection)
        (gen / "bindings/previous").unlink()
        (gen / "bindings/previous").write_bytes(marker_data)
        local_old = root / "datasets/previous/model.glb"
        local_old.parent.mkdir(parents=True)
        local_old.write_bytes(b"local-old")

        class Stub(BaseHTTPRequestHandler):
            def do_GET(self):
                body = self.server.response_asset
                self.send_response(200)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *args):
                pass

        upstream = HTTPServer(("127.0.0.1", 0), Stub)
        upstream.response_asset = b"gateway"
        latest = HTTPServer(("127.0.0.1", 0), Stub)
        latest.response_asset = b"latest"
        Thread(target=latest.serve_forever, daemon=True).start()
        self.addCleanup(latest.server_close)
        self.addCleanup(latest.shutdown)
        Thread(target=upstream.serve_forever, daemon=True).start()
        self.addCleanup(upstream.server_close)
        self.addCleanup(upstream.shutdown)
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            origin = f"http://127.0.0.1:{sock.getsockname()[1]}"
        config = root / "Caddyfile"
        config.write_text((HERE.parent / "Caddyfile").read_text()
                          .replace("assets.wotbtools.com {", origin + " {")
                          .replace("/srv/wotb-assets", root.as_posix())
                          .replace("{args[1]}:8136", "{args[1]}")
                          .replace("cloud-assets-g2:8136", f"127.0.0.1:{upstream.server_port}")
                          .replace("cloud-assets-g3:8136", f"127.0.0.1:{latest.server_port}")
                          .replace("import web_view g3 cloud-assets-g3", f"import web_view g3 127.0.0.1:{latest.server_port}")
                          .replace("import web_view g1 cloud-assets", f"import web_view g1 127.0.0.1:{upstream.server_port}")
                          .replace("import web_view g2 cloud-assets-g2", f"import web_view g2 127.0.0.1:{upstream.server_port}"))
        proc = subprocess.Popen(
            [os.environ["CADDY"], "run", "--config", str(config)],
            env={**os.environ, "WEB_DATASET": "supertest", "WEB_RELEASE": "frozen",
                 "WEB_LABEL": "Preview", "WEB_PREVIOUS_DATASET": "previous",
                 "WEB_PREVIOUS_ACTIVATION": "/web-views/g2/bindings/previous",
                 "WEB_WG20_DATASET": "12.0.0.20",
                 "WEB_PREVIOUS_LEGACY_ACTIVATION": "/web-views/g2/bindings/previous",
                 "HOME": str(root.parent)},
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.addCleanup(proc.wait, 5)
        self.addCleanup(proc.terminate)

        def caddy_get(path):
            try:
                with urlopen(origin + path, timeout=4) as res:
                    return res.status, res.read()
            except HTTPError as error:
                with error:
                    return error.code, error.read()

        for _ in range(100):
            if proc.poll() is not None:
                self.fail("Caddy exited")
            try:
                if caddy_get("/web/g2/versions.json") == (200, projection):
                    break
                time.sleep(.05)
            except OSError:
                time.sleep(.05)
        else:
            self.fail("Caddy did not start")
        # Legacy projection + legacy marker stay paired even before migration writes current.
        self.assertEqual(caddy_get("/versions.json"), (200, projection))
        self.assertEqual(caddy_get("/v/previous/model.glb"), (200, b"gateway"))
        self.assertEqual(caddy_get("/web/g2/v/previous/model.glb"), (200, b"gateway"))
        # Even after the state exists but before compatibility links are converted, routes stay paired.
        state_id = web.write_state(g2out, projection, {"previous": marker_data})
        web.activate_state(g2out, state_id)
        self.assertEqual(caddy_get("/versions.json"), (200, projection))
        self.assertEqual(caddy_get("/v/previous/model.glb"), (200, b"gateway"))
        web.ensure_layout(g2out)
        self.assertTrue((gen / "current").is_symlink())
        self.assertTrue(g2out.is_symlink())
        self.assertEqual(os.readlink(gen / "current"), current_target)
        self.assertTrue((gen / "bindings/previous").is_symlink())
        self.assertEqual(os.readlink(gen / "bindings/previous"), "../current/bindings/previous")
        self.assertEqual((gen / "bindings/previous").read_bytes(), marker_data)
        self.assertEqual(caddy_get("/versions.json"), (200, projection))
        self.assertEqual(caddy_get("/v/previous/model.glb"), (200, b"gateway"))
        self.assertEqual(caddy_get("/web/g2/v/previous/model.glb"), (200, b"gateway"))
        newest = root / "web-views/g3/versions.json"
        web.ensure_layout(newest, ["previous"])
        new_rows = json.loads(projection)
        for row in new_rows["datasets"]:
            if row["id"] == "previous":
                row["release"] = "frozen-previous-next"
        new_view = raw(new_rows)
        new_state = web.write_state(newest, new_view, {"previous": marker_data})
        self.assertEqual(caddy_get("/web/g3/versions.json")[0], 503)
        self.assertEqual(caddy_get("/v/previous/model.glb"), (200, b"gateway"))
        web.activate_state(newest, new_state)
        self.assertEqual(caddy_get("/versions.json"), (200, new_view))
        self.assertEqual(caddy_get("/web/g3/versions.json"), (200, new_view))
        self.assertEqual(caddy_get("/v/previous/model.glb"), (200, b"latest"))
        self.assertEqual(caddy_get("/web/g3/v/previous/model.glb"), (200, b"latest"))
        for prefix in ("", "/web/g2", "/web/g3"):
            request = Request(origin + prefix + "/v/previous/model.glb", method="OPTIONS", headers={
                "Origin": web.SITE, "Access-Control-Request-Method": "GET",
                "Access-Control-Request-Headers": "Range, If-None-Match",
            })
            with urlopen(request, timeout=4) as response:
                self.assertEqual(response.status, 204)
                self.assertEqual(response.headers["Access-Control-Allow-Origin"], web.SITE)
                self.assertEqual(response.headers["Access-Control-Max-Age"], "600")
                self.assertIn("Range", response.headers["Access-Control-Allow-Headers"])
        self.assertEqual(caddy_get("/web/g2/versions.json"), (200, projection))
        self.assertEqual(caddy_get("/web/g2/v/previous/model.glb"), (200, b"gateway"))

        # Do not serve a stale local tree before activation. g2 alone must not take over native.
        wg20 = "/v/12.0.0.20/model.glb"
        stale = root / "datasets/12.0.0.20/model.glb"
        stale.parent.mkdir()
        stale.write_bytes(b"stale")
        for prefix in ("", "/web/g1", "/web/g2", "/web/g3"):
            self.assertEqual(caddy_get(prefix + wg20)[0], 404)
        for view, body in ((g2out, projection), (newest, new_view)):
            web.ensure_layout(view, ["previous", "wg20"])
            markers = {"previous": marker_data, "wg20": marker_data}
            web.activate_state(view, web.write_state(view, body, markers))
            self.assertEqual(caddy_get("/web/g2" + wg20), (200, b"gateway"))
            for prefix in ("", "/web/g3"):
                if view == g2out:
                    self.assertEqual(caddy_get(prefix + wg20)[0], 404)
                else:
                    self.assertEqual(caddy_get(prefix + wg20), (200, b"latest"))
            self.assertEqual(caddy_get("/web/g1" + wg20)[0], 404)
            self.assertEqual(caddy_get("/v/previous/model.glb"), (200, b"latest"))

    def test_wg20_pins_share_one_non_default_release(self):
        pins = []
        for gen in ("g2", "g3"):
            primary, *extras = web.web_bindings(HERE / f"{gen}.env")
            pin, = [p for path, _, p in extras if path.stem == "wg20"]
            self.assertEqual(primary[2]["WEB_WG20_DATASET"], pin["WEB_DATASET"])
            self.assertEqual(pin["WEB_DATASET"], "12.0.0.20")
            self.assertTrue(pin["WEB_RELEASE"].startswith("12.0.0.20-"))
            pins.append(pin)
        self.assertEqual(*pins)

    def test_index_probe_rejects_corrupt_or_incomplete_responses(self):
        expected = entry(LARGE)
        for invalid in (LARGE[1:], LARGE + b" ", b"X" + LARGE[1:]):
            with self.assertRaises(ValueError):
                web.verify_index_stream(io.BytesIO(invalid), expected)
        for size in (cloud.PROBE_LIMIT, cloud.SMALL_LIMIT + 1):
            with self.assertRaisesRegex(ValueError, "size"):
                web.verify_index_stream(io.BytesIO(LARGE), dict(expected, bytes=size))

    def test_routes(self):
        self.enterContext(patch.dict(os.environ, {"no_proxy": "127.0.0.1"}))
        for path, data in {
            "current/version.json": raw(dict(self.catalog["datasets"][0], dataset_id="stable")),
            "current/index.json": b"stable", "datasets/stable/index.json": b"stable",
            "datasets/supertest/version.json": raw(dict(self.catalog["datasets"][1], dataset_id="supertest")),
            "datasets/supertest/model.glb": b"old", "diffs/index.json": b"diff", "diffs/a.gz": b"gz",
        }.items():
            target = self.root / path
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
        (self.root / "datasets/alias").symlink_to("stable")
        gateway = self.enterContext(cloud.AssetServer(("127.0.0.1", 0), self.index, 2))
        gateway.small_origin = web.SmallAssetOrigin(self.root)
        gateway.snapshot = web.FrozenSnapshot(self.index, gateway.small_origin, self.conf)
        Thread(target=gateway.serve_forever, daemon=True).start()
        self.addCleanup(gateway.shutdown)

        second = self.enterContext(cloud.AssetServer(("127.0.0.1", 0), self.index, 2))
        second.small_origin = web.SmallAssetOrigin(self.root)
        g2 = dict(self.conf, WEB_IMAGE_PROBE="tank_images/1.webp")
        second.snapshot = web.FrozenSnapshot(self.index, second.small_origin, g2)
        Thread(target=second.serve_forever, daemon=True).start()
        self.addCleanup(second.shutdown)

        @contextmanager
        def upstream(share, path, *, method, byte_range):
            sha = web.digest(MODEL)
            self.assertEqual(path, f"objects/{sha[:2]}/{sha}")
            data = MODEL
            headers = {}
            if byte_range:
                start, end = byte_range
                data = MODEL[start:end+1]
                headers["Content-Range"] = f"bytes {start}-{end}/{len(MODEL)}"
            response = io.BytesIO(data)
            response.status = 206 if byte_range else 200
            headers["Content-Length"] = str(len(data))
            response.getheader = headers.get
            yield response

        self.enterContext(patch.object(cloud, "open_cloud", upstream))
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            origin = f"http://127.0.0.1:{sock.getsockname()[1]}"
        base = origin + "/web/g1"
        config = self.root / "Caddyfile"
        config.write_text((HERE.parent / "Caddyfile").read_text().replace("assets.wotbtools.com {", origin + " {")
                          .replace("/srv/wotb-assets", self.root.as_posix())
                          .replace("{args[1]}:8136", "{args[1]}")
                          .replace("cloud-assets-g2:8136", "127.0.0.1:" + str(second.server_port))
                          .replace("import web_view g1 cloud-assets", "import web_view g1 127.0.0.1:" + str(gateway.server_port))
                          .replace("import web_view g2 cloud-assets-g2", "import web_view g2 127.0.0.1:" + str(second.server_port)))
        proc = subprocess.Popen([os.environ["CADDY"], "run", "--config", str(config)],
                                env={**os.environ, **self.conf, "HOME": str(self.root.parent)})
        self.addCleanup(proc.wait, 5)
        self.addCleanup(proc.terminate)

        def get(path, status=200, method="GET", **headers):
            try:
                res = urlopen(Request(origin + path, headers=headers, method=method), timeout=4)
            except HTTPError as error:
                res = error
            with res:
                self.assertEqual(res.status, status, path)
                self.assertEqual(res.url, origin + path)
                if status >= 400:
                    self.assertEqual(res.headers["Cache-Control"], "no-store")
                return res.read(), res.headers

        for _ in range(100):
            if proc.poll() is not None:
                self.fail("Caddy exited")
            try:
                get("/index.json")
                break
            except OSError:
                time.sleep(.05)
        model = "/v/supertest/model.glb"
        self.assertEqual(get("/v/stable/index.json")[0], b"stable")
        self.assertEqual(get("/v/alias/index.json")[0], b"stable")
        # Before the g2 projection exists, root /versions.json and the bound ID both
        # stay on the legacy catalog and local dataset.
        root_catalog = json.loads(get("/versions.json")[0])
        self.assertEqual(root_catalog, self.catalog)
        legacy_row = web.entries(root_catalog)["supertest"]
        legacy_stamp = json.loads(get("/v/supertest/version.json")[0])
        self.assertEqual((legacy_row["release"], legacy_stamp["release"]), ("old", "old"))
        self.assertEqual(get(model)[0], b"old")
        self.assertTrue(web.readiness(base, self.conf)["ready"])
        get("/web/g2/versions.json", 503)
        next_pin = self.pin.with_name("g2.env")
        next_pin.write_bytes(self.pin.read_bytes())
        web.publish(self.root, self.index, next_pin, self.expected, "absent")
        g2_view = (self.root / "web-views/g2/versions.json").read_bytes()
        self.assertEqual(get("/web/g2/versions.json")[0], self.out.read_bytes())
        root_catalog, root_headers = get("/versions.json")
        self.assertEqual(root_catalog, g2_view)
        self.assertEqual(root_headers["Cache-Control"], "public, max-age=60, must-revalidate")
        root_row = web.entries(json.loads(root_catalog))["supertest"]
        frozen_stamp = json.loads(get("/v/supertest/version.json")[0])
        self.assertEqual((root_row["release"], frozen_stamp["release"]), ("frozen", "frozen"))
        self.assertEqual(get(model)[0], MODEL)
        self.assertEqual(get(model, 206, Range="bytes=0-3")[0], b"glTF")
        # Lost projection rolls both the catalog and the root dataset back together.
        g2_view_path = self.root / "web-views/g2/versions.json"
        g2_current = self.root / "web-views/g2/current"
        g2_state = os.readlink(g2_current)
        g2_current.unlink()
        fallback_catalog = json.loads(get("/versions.json")[0])
        self.assertEqual(fallback_catalog, self.catalog)
        fallback_row = web.entries(fallback_catalog)["supertest"]
        fallback_stamp = json.loads(get("/v/supertest/version.json")[0])
        self.assertEqual((fallback_row["release"], fallback_stamp["release"]), ("old", "old"))
        self.assertEqual(get(model)[0], b"old")
        get("/web/g2/versions.json", 503)
        g2_current.symlink_to(g2_state)
        self.assertEqual(get("/versions.json")[0], g2_view)
        self.assertEqual(get(model)[0], MODEL)
        self.assertEqual(get("/web/g2/index.json")[0], b"stable")
        self.assertTrue(web.readiness(origin + "/web/g2", g2)["ready"])
        for name, expected in [("tank_images/1.webp", b"tank"), ("cover/a.webp", b"map"), ("ui/sub/a.webp", b"icon")]:
            for prefix in ("/web/g2", ""):
                url = prefix + "/v/supertest/" + name
                image, headers = get(url, **{"Accept-Encoding": "gzip"})
                self.assertEqual(image, expected)
                self.assertEqual(headers["Content-Type"], "image/webp")
                self.assertEqual(headers["X-Wotb-Asset-Source"], "ali-small")
                self.assertEqual(get(url, 206, Range="bytes=0-1")[0], expected[:2])
        self.assertFalse(gateway.snapshot.read()["local_images"])
        self.assertFalse(cloud.small_image("map2d/a.webp"))
        self.assertFalse(cloud.small_image("glb/1/a.webp"))
        key = web.digest(b"tank")
        (second.small_origin.root / key[:2] / (key + ".gz")).unlink()
        with self.assertRaises(HTTPError) as missing_image:
            web.readiness(origin + "/web/g2", g2)
        self.assertEqual(missing_image.exception.code, 502)
        key = web.digest(LARGE)
        (second.small_origin.root / key[:2] / (key + ".gz")).unlink()
        with self.assertRaises(HTTPError) as missing:
            web.readiness(origin + "/web/g2", self.conf)
        self.assertEqual(missing.exception.code, 502)
        self.assertTrue(web.readiness(base, self.conf)["ready"])
        second.shutdown()
        second.server_close()
        get("/web/g2" + model, 502)
        get(model, 502)
        self.assertEqual(get("/versions.json")[0], g2_view)
        self.assertEqual(get("/web/g1" + model)[0], MODEL)
        self.assertEqual(get("/web/g1/index.json")[0], b"stable")
        for name in ("stable", "alias"):
            self.assertEqual(get(f"/web/g1/v/{name}/index.json")[0], b"stable")
        self.assertEqual(get("/web/g1/diffs/index.json")[0], b"diff")
        self.assertEqual(get("/web/g1/diffs/a.gz")[0], b"gz")
        get("/web/g1/compare/v1/x", 410)
        get("/web/g1/v/supertest/missing.json", 404)
        path = "/web/g1" + model
        body, headers = get(path)
        self.assertEqual(body, MODEL)
        self.assertEqual(get(path, method="HEAD")[1]["Content-Length"], str(len(body)))
        self.assertEqual(get(path, 206, Range="bytes=0-3")[0], b"glTF")
        get(path, 304, **{"If-None-Match": headers["ETag"]})
        key = web.digest(b"[1]")
        (gateway.small_origin.root / key[:2] / (key + ".gz")).unlink()
        get("/web/g1/v/supertest/bases.json", 502)
        get("/web/g1/v/supertest/bases.json", 502, method="HEAD")
        g1_current = self.root / "web-views/g1/current"
        g1_state = os.readlink(g1_current)
        g1_current.unlink()
        get("/web/g1/versions.json", 503)
        g1_current.symlink_to(g1_state)
        self.index.with_suffix(".sha256").write_text("0"*64)
        get(path, 503)
        self.index.with_suffix(".sha256").write_text(web.checksum(self.index))
        self.assertEqual(get(path)[0], MODEL)
        self.index.unlink()
        self.catalog["datasets"][0]["release"] = "restored"
        self.local.write_bytes(raw(self.catalog))
        (self.root / "current/version.json").write_bytes(raw(dict(self.catalog["datasets"][0], dataset_id="stable")))
        web.publish(self.root, self.index, self.pin, "", "", rollback_default="stable")
        web.publish(self.root, self.index, next_pin, "", "", rollback_default="stable")
        rows = web.entries(json.loads(get("/web/g1/versions.json")[0]))
        self.assertEqual((rows["stable"]["release"], rows["supertest"]["release"]), ("restored", "frozen"))
        # Rollback keeps each catalog row paired with the frozen binding stamp.
        self.assertEqual((rows["supertest"]["release"], frozen_stamp["release"]), ("frozen", "frozen"))
        for name in web.IDENTITY:
            self.assertEqual(rows["supertest"][name], frozen_stamp[name])
        root_rows = web.entries(json.loads(get("/versions.json")[0]))
        current = json.loads(get("/version.json")[0])
        self.assertEqual((root_rows["stable"]["release"], current["release"]), ("restored", "restored"))
        self.assertEqual((current["dataset_id"], root_rows["supertest"]["release"]), ("stable", "frozen"))
        g2_rows = web.entries(json.loads(g2_view_path.read_bytes()))
        for name in web.IDENTITY:
            self.assertEqual(g2_rows["supertest"][name], frozen_stamp[name])
        get(path, 503)
        with self.assertRaises(HTTPError):
            web.readiness(base, self.conf)
        self.assertEqual(get("/web/g1/index.json")[0], b"stable")
        gateway.shutdown()
        gateway.server_close()
        get(path, 502)


if __name__ == "__main__":
    if len(sys.argv) == 3:
        fixture(*map(Path, sys.argv[1:]))
    else:
        unittest.main()
