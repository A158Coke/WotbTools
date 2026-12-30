"""Verify the raw JSON path, before any Python float conversion."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


def node(kind, inputs, **fields):
    return {"type": "Scenario" + kind + "Node", "node": fields, "connections": {
        str(i): {"target": target, "pinIn": pin, "pinOut": source}
        for i, (pin, source, target) in enumerate(inputs)}}


class BatchTraceTests(unittest.TestCase):
    def test_batch_keeps_underflow_distinct_from_zero(self):
        nodes = {
            "enter": node("Event", [("event", "exec", "branch")], **{"ScenarioEventNode.eventName": "Added"}),
            "branch": node("Branch", [("condition", "result", "eq")]),
            "eq": node("Function", [("a", "result", "read")], **{
                "scenarioFunctionNode.className": "float32", "scenarioFunctionNode.functionName": "==",
                "defaults": {"b": {"any.type": "float32", "any.value": 0.}}}),
            "read": node("Function", [], **{
                "scenarioFunctionNode.className": "TankComponent", "scenarioFunctionNode.functionName": "GetGunAngle"}),
        }
        scene = {"#hierarchy": [{"name": "unit", "id": 2, "components": {
            "0": {"comp.typename": "ScenarioComponent", "scenario.scriptId": "a"}}}],
            "#sceneComponents": {"0": {"ssc.scripts": {"a": {"nodes": nodes}}}}}
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)

            def write(name, obj):
                raw = json.dumps(obj).encode()
                (root / name).write_bytes(raw)
                return hashlib.sha256(raw).hexdigest()

            digest = write("scene.json", scene)
            index = write("index.json", {"schema": 1, "clips": {}, "scenes": {
                "x": {"sceneData": "scene.json", "references": {}}}})
            values = ["1e-400", "-1e-400", "0e-400", "-0.0", "1e-323", "0.25"]
            jobs = [dict(file="scene.json", trace=dict(schema=1, sceneSha256=digest, until=1.,
                         events=[dict(at=.5, owner=2, entry="enter")],
                         observations=[dict(owner=2, entry="enter", ordinal=0, node="read", value=f"raw{i}")]))
                    for i in range(len(values))]
            raw = json.dumps(dict(scenes={"scene.json": digest}, effectsSha256=index, hosts=jobs))
            for i, value in enumerate(values):
                raw = raw.replace(f'"raw{i}"', value)
            proc = subprocess.run([sys.executable, Path(__file__).with_name("compile_traces.py"), root],
                                  input=raw.encode(), capture_output=True, check=True, timeout=30)
            results = json.loads(proc.stdout)["hosts"]
            self.assertEqual([r["status"] for r in results], ["review", "review", "ok", "ok", "review", "ok"])
            for i in (0, 1, 4):
                self.assertEqual(results[i]["events"], [])
                self.assertEqual(results[i]["unusedHost"], [[2, "enter", 0, "read"]])
                self.assertIn("float32", results[i]["blocked"][0]["reason"])
