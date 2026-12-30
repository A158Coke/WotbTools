"""Batch isolated preview inputs against the Agent checkout on PYTHONPATH.

The caller checks the package inventory. Verify the digests again before
running the offline compiler. Never substitute missing random or host inputs.
"""
import hashlib
import json
from pathlib import Path
import sys

from attachment_scenario_motion import read_scene_clips
from attachment_scenario_trace import ScenarioSession, replay
from export_tank_camouflage import visit


def checked_file(root, name, digest):
    path = (root / name).resolve(strict=True)
    if not path.is_relative_to(root) or not path.is_file():
        raise ValueError("Scenario input outside the effects package")
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != digest:
        raise ValueError(f"Changed input: {name}")
    return path, data


def entries(scene):
    if any("ScenarioComponent" in c for _, c, _ in visit(scene)):
        for owner, script in ScenarioSession(scene, ()).bindings.items():
            for key, entry in script["nodes"].items():
                if entry["type"] == "ScenarioEventNode":
                    yield owner, key


def run(root, request):
    index, _ = checked_file(root, "index.json", request["effectsSha256"])
    cases = []
    bound = []
    hosts = []
    for name, digest in request["scenes"].items():
        path, raw = checked_file(root, name, digest)
        # Keep the isolated historical series. A bound run also receives
        # start, completion and activation callbacks from the real clips.
        clips = read_scene_clips(path, index)
        if clips[1] != request["effectsSha256"]:
            raise ValueError("Changed effects index")
        for owner, key in entries(json.loads(raw)):
            for times in ([0.], [.1, .25, .25, 2., 5.5]):
                events = [dict(at=t, owner=owner, entry=key, delta=1 / 60) for t in times]
                trace = dict(schema=1, sceneSha256=digest, until=8., events=events)
                source = dict(file=name, owner=owner, entry=key, inputs=len(events))
                cases.append(dict(**source, result=replay(raw, trace)))
                bound.append(dict(**source, result=replay(raw, trace, effects=clips)))
    for job in request["hosts"]:
        name = job["file"]
        path, raw = checked_file(root, name, request["scenes"][name])
        clips = read_scene_clips(path, index)
        if clips[1] != request["effectsSha256"]:
            raise ValueError("Changed effects index")
        hosts.append(replay(raw, job["trace"], effects=clips))
    if not cases:
        raise ValueError("No bound Scenario entries")
    return {"cases": cases, "bound": bound, "hosts": hosts}


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit("Expected the local effects directory and a JSON request on stdin")
    # Use the same decoder as the Agent CLI. A nonzero JSON token can
    # already have become 0.0 before the host checks its float32 range.
    from attachment_scenario_trace import _trace_float
    result = run(Path(sys.argv[1]).resolve(strict=True), json.load(sys.stdin.buffer, parse_float=_trace_float))
    print(json.dumps(result, allow_nan=False))
