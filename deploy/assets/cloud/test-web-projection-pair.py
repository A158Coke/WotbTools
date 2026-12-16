"""Regression coverage for coordinated g2/g3 projections and g3 deployment readiness."""

from io import BytesIO
import json
import os
from pathlib import Path
from runpy import run_path
import tempfile
import unittest
from unittest.mock import patch
from urllib.error import HTTPError

import web_view as web
import web_projection_pair as pair

fixtures = run_path(str(Path(__file__).with_name("test-web-view.py")))


class ProjectionTest(unittest.TestCase):
    def test_same_id_update_and_rollback_refresh_both_generations_atomically(self):
        work = Path(self.enterContext(tempfile.TemporaryDirectory()))
        root = work / "assets"
        private = work / "private"
        index, original = fixtures["fixture"](root, private)
        stable = dict(id="stable", release="old", status="active", label="Stable",
                      manifest_sha256="1" * 64, content_digest="sha256:" + "2" * 64)
        local = root / "versions.json"
        local.write_bytes(web.catalog_bytes(dict(schema=1, default="stable", datasets=[stable])))
        metadata = {}
        for g, old_release in (("g2", "original"), ("g3", "next")):
            # Each generation uses an independent private index path.
            index_dir = private / g
            index_dir.mkdir()
            current_index = index_dir / "index.json"
            current_index.write_bytes(index.read_bytes())
            current_index.with_suffix(".sha256").write_text(web.checksum(current_index))
            extra_index, extra_pin, _ = fixtures["extra_fixture"](root, index_dir, release=old_release, generation=g)
            public_extra_dir = private / f"{g}.d"
            public_extra_dir.mkdir()
            (public_extra_dir / "previous.env").write_bytes(extra_pin.read_bytes())
            pin = private / f"{g}.env"
            pin.write_text(original.read_text() + "WEB_PREVIOUS_DATASET=previous\n"
                           f"WEB_PREVIOUS_ACTIVATION=/web-views/{g}/bindings/previous\n")
            out = root / "web-views" / g / "versions.json"
            expected = ",".join(web.checksum(p) for p in (local, out, pin, current_index,
                                                         public_extra_dir / "previous.env", extra_index))
            web.publish(root, current_index, pin, expected, web.checksum(local))
            metadata[g] = (out, pin, current_index)

        def read():
            return {g: web.entries(json.loads(out.read_bytes())) for g, (out, _, _) in metadata.items()}

        def formal_releases():
            return tuple(rows["stable"]["release"] for rows in read().values())

        g3out, pin, idx = metadata["g3"]
        old_markers = {g: web.existing_markers(out) for g, (out, _, _) in metadata.items()}
        self.assertEqual(formal_releases(), ("old", "old"))
        self.assertEqual(os.readlink(g3out.parent / "current"), "../current/g3")
        local.write_bytes(web.catalog_bytes(dict(schema=1, default="stable",
                                                 datasets=[dict(stable, release="updated")])))
        samples = []
        change = pair.replace_symlink

        def observe(path, target):
            samples.append(formal_releases())
            change(path, target)
            samples.append(formal_releases())

        with patch.object(pair, "replace_symlink", observe):
            web.publish(root, idx, pin, "", "")
        self.assertIn(("updated", "updated"), samples)
        self.assertTrue(all(first == second for first, second in samples))
        local.write_bytes(web.catalog_bytes(dict(schema=1, default="stable", datasets=[stable])))
        web.publish(root, idx, pin, "", "", rollback_default="stable")
        self.assertEqual(formal_releases(), ("old", "old"))
        self.assertEqual(tuple(rows["previous"]["release"] for rows in read().values()), ("original", "next"))
        self.assertEqual({g: web.existing_markers(out) for g, (out, _, _) in metadata.items()}, old_markers)


class ReadinessTest(unittest.TestCase):
    def test_direct_gate_requires_g3_assets_and_immutable_binary_when_root_advances(self):
        stable = {"id": "stable", "status": "active", "label": "Stable", "content_digest": "sha256:stable"}
        older = {"id": "previous", "status": "active", "label": "Previous", "content_digest": "sha256:old",
                 "release": "old", "manifest_sha256": "original"}
        newer = {**older, "release": "new", "manifest_sha256": "updated", "content_digest": "sha256:new"}
        catalog = lambda row: {"schema": 1, "default": "stable", "datasets": [stable, row]}
        native = web.FALLBACK.rsplit("/web/", 1)[0]
        latest = native + "/web/g3"
        responses = {native: catalog(newer), web.FALLBACK: catalog(older),
                     latest: catalog(newer), web.DIRECT: catalog(older)}
        old_pin = {"WEB_DATASET": "previous", "WEB_RELEASE": "old", "WEB_BINARY_PROBE": "model.glb"}
        new_pin = {**old_pin, "WEB_RELEASE": "new", "WEB_MANIFEST_SHA256": "updated", "WEB_CONTENT_DIGEST": "sha256:new"}
        probe_item = {"sha256": "hash", "bytes": 42}

        class Response(BytesIO):
            status = 200
            headers = {"Access-Control-Allow-Origin": web.SITE}

        class Opener:
            def open(self, request, *, timeout):
                base = request.full_url.removesuffix("/versions.json")
                return Response(json.dumps(responses[base]).encode())

        def unavailable(get, client, url, pin, row, **kwargs):
            if url.startswith(latest):
                raise HTTPError(url, 503, "test g3 unavailable", {}, None)
            return {"model.glb": probe_item}

        with (patch.object(web, "build_opener", return_value=Opener()),
              patch.object(web, "check_default"),
              patch.object(web, "check_direct_catalog"),
              patch.object(web, "direct_model") as binary,
              patch.object(web, "probe_binding", side_effect=unavailable) as probe):
            with self.assertRaisesRegex(ValueError, "missing native generation pin"):
                web.readiness(web.DIRECT, [old_pin])
            responses[native] = catalog(older)
            with self.assertRaisesRegex(ValueError, "projection differs"):
                web.readiness(web.DIRECT, [old_pin], [new_pin])
            responses[native] = catalog(newer)
            with self.assertRaises(HTTPError):
                web.readiness(web.DIRECT, [old_pin], [new_pin])
            self.assertFalse(binary.called)
            probe.side_effect = None
            probe.return_value = {"model.glb": probe_item}
            self.assertTrue(web.readiness(web.DIRECT, [old_pin], [new_pin])["ready"])
            self.assertEqual(probe.call_args.args[2:5], (native + "/v/previous/", new_pin, newer))
            self.assertEqual(binary.call_args.args[1:], (web.DIRECT + "/v/new/model.glb", probe_item))


if __name__ == "__main__":
    unittest.main()
