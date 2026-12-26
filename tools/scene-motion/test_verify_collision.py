"""Independent collision and input-integrity fixtures for the scene audit."""
from hashlib import sha256
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import numpy as np

from compile_traces import checked_file
from verify_collision import accessor, check_modules, compare_geometry, release_files


class Geometry:
    groups = {7: {}}

    def __init__(self):
        self.vertices = np.zeros((4, 7), dtype="<f4")
        self.vertices[0, 6], self.vertices[2, 6] = 12., 3.
        self.vertices[2, 3] = -np.nan

    def verts(self, key):
        return self.vertices

    def indices(self, key):
        return [0, 1, 2, 2, 3, 1]


class CollisionChecks(unittest.TestCase):
    def test_plate_identity_triangle_order_and_source_nan_are_independent(self):
        rc = {"comp.typename": "RenderComponent", "rc.renderObj": {"ro.batches": {
            "0": {"rb.datasource": {"$bytes": "0700000000000000"}}}}}
        scene = {"#hierarchy": [{"name": "hull", "components": {"0": rc}}]}
        geometry = Geometry()
        pos = geometry.vertices[:, :3].copy()
        normals = geometry.vertices[:, 3:6].copy()
        normals[2, 0] = np.nan
        rows = [("hull_armor_12", pos, normals, [0, 1, 2]), ("hull_armor_3", pos, normals, [2, 3, 1])]
        stats, parts = compare_geometry(scene, geometry, rows)
        self.assertEqual(stats["plateRuns"], 2)
        self.assertEqual(stats["nonFiniteNormalVertices"], 1)
        self.assertEqual(stats["affectedTriangles"], 2)
        self.assertEqual(parts, {"hull": 1})
        for bad in (rows[::-1], rows[:1], rows + rows[:1],
                    [(*rows[0][:3], [1, 0, 2]), rows[1]], [(rows[0][0], pos, pos, rows[0][3]), rows[1]]):
            with self.assertRaises(ValueError):
                compare_geometry(scene, geometry, bad)

    def test_empty_part_is_distinct_from_a_missing_mapping(self):
        cfg = {"id": 0, "turret_node": 2, "gun_node": 3, "gun_plates": {}}
        self.assertEqual(check_modules([cfg], {"turret_02": 1, "gun_03": 0}),
                         [{"config": 0, "part": "gun_03", "declaredPlates": 0}])
        with self.assertRaises(ValueError):
            check_modules([cfg], {"turret_02": 1, "gun_01": 1})

    def test_truncated_accessor_and_changed_package_fail_before_comparison(self):
        doc = {"bufferViews": [{"byteLength": 2, "buffer": 0}], "accessors": [
            {"componentType": 5123, "count": 2, "bufferView": 0, "type": "SCALAR"}]}
        with self.assertRaises(ValueError):
            accessor(doc, bytes(4), 0, 1)
        with TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            part = root / "scene"
            part.write_bytes(b"source")
            digest = sha256(part.read_bytes()).hexdigest()
            manifest = json.dumps({"files": [{"path": "scene", "sha256": digest, "bytes": 6}]}).encode()
            (root / "manifest.json").write_bytes(manifest)
            (root / "version.json").write_text(json.dumps({"manifest_sha256": sha256(manifest).hexdigest()}))
            _, read = release_files(root)
            self.assertEqual(read("scene"), checked_file(root, "scene", digest)[1])
            part.write_bytes(b"mutate")
            with self.assertRaises(ValueError):
                read("scene")
            with self.assertRaises(ValueError):
                checked_file(root, "scene", digest)
            with self.assertRaises(ValueError):
                checked_file(root, __file__, digest)


if __name__ == "__main__":
    unittest.main()
