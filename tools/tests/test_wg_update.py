"""No credentials, network, launcher or production asset bytes."""
from datetime import datetime, timezone
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch, Mock

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools"))
from wg_asset_candidate import LOCK, digest
from wg_asset_contract import check
from wg_asset_source import ContractError, exclusions_for
from wg_policy import apply_rules, authorize, fingerprint, policy, verify_policy
import wg_official as official
import wg_update as update
from wg_update_state import decide, historical, load, reserve, store, target_key


def module(name):
    spec = importlib.util.spec_from_file_location(name, ROOT / "deploy/assets" / (name + ".py"))
    value = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(value)
    return value


host = module("wg-receive")
release = host.release


class WGUpdate(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)

    def test_contract_lf_missing_and_drift(self):
        check(ROOT, LOCK)
        file = self.root / "f"
        lock = {"consumer_contract": {"f": digest(b"a\n")}}
        file.write_bytes(b"a\r\n")
        check(self.root, lock)
        for data in (b"b", None):
            file.unlink() if data is None else file.write_bytes(data)
            with self.assertRaises(ContractError) as error:
                check(self.root, lock)
            self.assertEqual(error.exception.exit_code, 12)
            self.assertIn("actual", error.exception.entry["actual"]["f"])

    def test_exclusions_follow_identity_not_component_build(self):
        p = policy()
        source = {k: p[k] for k in ("channel", "profile", "platform", "visualRefresh")}
        source["selection"] = {"wgc_build": "11.23.0.1"}
        self.assertEqual(exclusions_for(source, LOCK), {})
        apply_rules(source)
        self.assertEqual(len(exclusions_for(source, LOCK)), 20)
        source["exclusions"] = [dict(row) for row in source["exclusions"]]
        source["exclusions"][0]["stem"] += "x"
        with self.assertRaises(ContractError):
            apply_rules(source)

    def test_history_never_confers_current_eligibility(self):
        revision = "a" * 40
        store(self.root / "tools/wg_assets.lock.json", {"old": True})
        store(self.root / "candidate.json", {"private": True})
        index = {"repository": "A158Coke/WotbTools", "revision": revision, "checkout": str(self.root),
                 "lock": update.sha_file(self.root / "tools/wg_assets.lock.json"),
                 "receipt": update.sha_file(self.root / "candidate.json"), "python": "python", "tool_root": "agent"}
        with patch("subprocess.check_output", side_effect=[revision.encode(), b"", b'{"state":"verified","publishable":true}']):
            result = historical(index, self.root)
            self.assertFalse(result["current_promotion_eligible"])
        store(self.root / "candidate.json", {})
        with patch("subprocess.check_output", side_effect=[revision.encode(), b""]), self.assertRaises(ContractError):
            historical(index, self.root)

    def test_audit_dispatch_binds_archived_grant_and_rejects_live_result(self):
        revision = "a" * 40
        store(self.root / "tools/wg_assets.lock.json", {"old": True})
        grant = self.root / "original.json"
        store(grant, {"id": "original"})
        approval = {"grant": {"sha256": update.sha_file(grant)}}
        store(self.root / "candidate.json", {"recipe": {"distribution": "approved", "approval": approval}})
        index = {"repository": "A158Coke/WotbTools", "revision": revision, "checkout": str(self.root),
                 "lock": update.sha_file(self.root / "tools/wg_assets.lock.json"),
                 "receipt": update.sha_file(self.root / "candidate.json"), "python": "python", "tool_root": "agent",
                 "archived_grant": str(grant), "validated_at": "2021-03-01T00:00:00Z"}
        result = (b'{"state":"audited","audit_mode":"historical",'
                  b'"current_promotion_eligible":false,"publishable":false}')
        with patch("subprocess.check_output", side_effect=[revision.encode(), b"", result]) as child:
            self.assertFalse(historical(index, self.root)["current_promotion_eligible"])
            self.assertEqual(child.call_args.args[0][3:8],
                             ["audit-archive", "--archived-grant", grant, "--validated-at", index["validated_at"]])
        with patch("subprocess.check_output", side_effect=[revision.encode(), b"", b'{"state":"verified"}']):
            with self.assertRaises(ContractError):
                historical(index, self.root)
        store(grant, {"id": "replacement"})
        with patch("subprocess.check_output", side_effect=[revision.encode(), b""]), self.assertRaises(ContractError):
            historical(index, self.root)

    def test_archive_cli_never_emits_publishable_candidate(self):
        from wg_asset_cli import main
        out = io.StringIO()
        grant = self.root / "archived.json"
        instant = "2021-03-01T00:00:00+00:00"
        argv = ["audit-archive", "--archived-grant", str(grant), "--validated-at", instant,
                "--candidate", str(self.root / "candidate"), "--tool-root", str(self.root / "tools"),
                "--tool-lock", str(ROOT / "tools/wg_assets.lock.json"), "--out", str(self.root / "results")]
        receipt = {"candidate_id": "wg-archive", "distribution": "approved",
                   "recipe": {"approval": {}, "generator": {"dirty": False}}}
        with patch("wg_asset_cli.validate_saved", return_value=receipt) as validate, patch("sys.stdout", out):
            self.assertEqual(main(argv), 0)
        self.assertEqual(validate.call_args.kwargs["archive"], (grant, datetime.fromisoformat(instant)))
        result = json.loads(out.getvalue())
        self.assertIsNone(result["candidate"])
        self.assertFalse(result["publishable"])
        self.assertFalse(result["current_promotion_eligible"])
        self.assertEqual(result["audit_mode"], "historical")

    def test_archived_approval_checks_historical_scope_without_live_access(self):
        p = policy()
        build = "11.22.0.6639"
        instant = datetime(2021, 3, 1, tzinfo=timezone.utc)
        grant = self.root / "archive.json"
        store(grant, {"schema": "wg-distribution-v1", "status": "approved", "issuer": "fixture", "reference": "test",
                      "id": "expired", "platform": "windows", "channel": official.CHANNEL,
                      "scope": "public-wgc-vehicle-pack-including-baseline", "localizations": ["en", "ru", "zh-Hans"],
                      "valid_from": "2020-01-01T00:00:00Z", "valid_until": "2022-01-01T00:00:00Z",
                      "first": build, "last": build, "policy": fingerprint(p)})
        identity = {k: p[k] for k in ("roster", "platform", "profile", "channel")}
        identity.update(source_locator={"wgc_build": build}, input_manifest_sha256="input")
        supplements = dict.fromkeys(("en", "ru", "zh-Hans"), "sha")
        acquisition = {"schema": "wgc-acquisition-v1", "method": "official-7z", "manifest": "manifest",
                       "input": "input", "channel": official.CHANNEL, "build": build, "supplements": supplements}
        hashes = {"wgc-acquisition": fingerprint(acquisition), "distribution-authorization": update.sha_file(grant)}
        records = [{"kind": k, "sha256": v} for k, v in hashes.items()]
        approval = {"kind": "policy", "identity": fingerprint(identity), "policy": fingerprint(p),
                    "supplements": supplements, "distribution": "approved", "records": hashes, "manifest": "manifest",
                    "grant": {"id": "expired", "sha256": update.sha_file(grant)}}
        recipe = {"approval": approval, "source_identity": identity, "supplements": supplements,
                  "source": {"wgcBuild": build, "channel": official.CHANNEL}, "distribution": "approved",
                  "visualRefresh": p["visualRefresh"], "approvedRemovals": p["approvedRemovals"],
                  "exclusions": {str(v["tankId"]): v for v in p["exclusions"]}}
        with patch("wg_policy.authorize", side_effect=AssertionError("live grant accessed")):
            verify_policy(recipe, records, archive=(grant, instant))
        with self.assertRaises(ContractError):
            verify_policy(recipe, records, grant)
        with self.assertRaises(ContractError):
            verify_policy(recipe, records, archive=(grant, instant.replace(year=2022)))
        store(grant, {**load(grant), "issuer": "different"})
        with self.assertRaises(ContractError):
            verify_policy(recipe, records, archive=(grant, instant))

    def test_grant_scope_and_revocation(self):
        grant = {"schema": "wg-distribution-v1", "status": "approved", "issuer": "fixture", "reference": "test",
                 "id": "fixture", "platform": "windows", "channel": official.CHANNEL,
                 "scope": "public-wgc-vehicle-pack-including-baseline", "localizations": ["en", "ru", "zh-Hans"],
                 "valid_from": "2020-01-01T00:00:00Z", "valid_until": "2099-01-01T00:00:00Z",
                 "first": "11.22.0.1", "last": "11.22.0.10", "policy": fingerprint(policy())}
        path = self.root / "grant"
        store(path, grant)
        self.assertEqual(authorize(path, "11.22.0.9")["id"], "fixture")
        for change in ({"status": "revoked"}, {"last": "11.22.0.8"}, {"valid_until": "2021-01-01T00:00:00Z"},
                       {"channel": "test"}, {"localizations": ["en"]}, {"policy": "other"}):
            store(path, {**grant, **change})
            with self.assertRaises(ContractError):
                authorize(path, "11.22.0.9")

    def test_official_source_and_hashes(self):
        build = "11.22.0.6639"
        name = f"wotb_{build}_client.wgpkg.001"
        torrent = (b"d4:infod5:filesld6:lengthi3e4:pathl34:" + name.encode() +
                   b"e4:sha120:" + b"x" * 20 + b"ee4:name12:" + build.encode() +
                   b"12:piece lengthi3e6:pieces20:" + b"x" * 20 + b"ee")
        xml = f"""<protocol name="patches_chain" version="1.11">
          <meta_need_update>False</meta_need_update><delay_preload>False</delay_preload>
          <version_name>11.22.0</version_name><web_seeds><url>{official.CDN}</url></web_seeds>
          <patches_chain type="install"><patch><part>client</part>
          <version_from>0</version_from><version_to>{build}</version_to>
          <files><file><name>{build}/{name}</name><size>3</size><unpacked_size>8</unpacked_size></file></files>
          <torrent><hash>{digest(torrent)}</hash><urls><url>{official.CDN}{build}/wotb_{build}_client.torrent</url>
          </urls></torrent></patch></patches_chain></protocol>""".encode()
        with patch.object(official, "fetch", side_effect=[xml, torrent]):
            self.assertEqual(official.probe()[0]["build"], build)
        for broken in (xml.replace(b"client", b"other"), xml.replace(b"False", b"True"), xml.replace(b"dl-", b"evil-"),
                       xml.replace(b"<size>3", b"<size>5"), xml.replace(b"11.22.0.6639/", b"../"), b"<html/>"):
            with patch.object(official, "fetch", side_effect=[broken, torrent]), self.assertRaises(ContractError):
                official.probe()
        with patch.object(official, "fetch", side_effect=[xml, torrent + b"x"]), self.assertRaises(ContractError):
            official.probe()
        for url in ("https://localhost/", "http://127.0.0.1/", "https://stufficons.wgcdn.co.evil/"):
            with self.assertRaises(ContractError):
                official.fetch(url, 4)

    def test_resume_across_splits(self):
        def part(data):
            return {"name": data.decode(), "size": len(data), "sha1": hashlib.sha1(data).hexdigest()}
        manifest = {"piece": 4, "parts": [part(b"abcdef"), part(b"ghi")],
                    "pieces": "".join(part(x)["sha1"] for x in (b"abcd", b"efgh", b"i"))}
        path = self.root / "partial"
        path.write_bytes(b"abcdx")
        with patch.object(official, "fetch", side_effect=[b"ef", b"gh", b"i"]) as fetch:
            official.acquire(manifest, path)
            self.assertEqual(fetch.call_count, 3)
            official.acquire(manifest, path)
            self.assertEqual(fetch.call_count, 3)
        self.assertEqual(path.read_bytes(), b"abcdefghi")
        path.write_bytes(b"abcx")
        with patch.object(official, "fetch", return_value=b"fake"), self.assertRaises(ContractError):
            official.acquire(manifest, path)

    def test_protected_diff_and_unknown_inputs(self):
        report = {"added": [], "removed": [], "changesByTank": {},
                  "protectedBaseline": [{"tankId": 37, "inOfficialInput": True}]}
        update.validate_diff(report)
        for change in ({"changesByTank": {"37": {}}}, {"added": [{"tankId": 1}]}, {"removed": [{"tankId": 1}]}):
            with self.assertRaises(ContractError):
                update.validate_diff({**report, **change})

    def test_three_cycles_do_not_replan(self):
        values = ["official", {"en": "1"}, "impl", {"id": "grant"}, 1]
        key = target_key(*values)
        for i in range(len(values)):
            changed = values.copy()
            changed[i] = "different"
            self.assertNotEqual(key, target_key(*changed))
        status = {"current": "D"}
        self.assertEqual(decide(status, key, None), "BUILD")
        saved = {"old": "D"}
        self.assertEqual(decide(status, key, saved), "RESUME")
        status = {"current": "A", "published": {"key": key, "target": "A", "verified": True}}
        for state in (saved, None):
            self.assertEqual(decide(status, key, state), "ALREADY_CURRENT")
        for change in ({"current": "D"}, {"pending": "abc"}, {"hold": True}):
            with self.assertRaises(ContractError):
                decide({**status, **change}, key, saved)
        with self.assertRaises(ContractError):
            decide({"current": "D"}, key, {**saved, "published": True})

    def test_dry_then_publish_and_lost_response(self):
        from contextlib import ExitStack
        old = {"dataset": "D", "release": "R", "manifest": digest(b"base"), "content": "stable"}
        base = self.root / "baselines" / old["manifest"]
        base.mkdir(parents=True)
        (base / "manifest.json").write_bytes(b"base")
        status = {"current": old, "link": "datasets/D", "enabled": True, "generation": 2}
        name = "wg-" + "a" * 32
        candidate = self.root / name
        candidate.mkdir()
        grant = {"id": "grant"}
        status.update(grant=grant, policy=fingerprint(policy()), plan=1)
        manifest = {"build": "11.22.0.1"}
        sample = {"approval": {"manifest": fingerprint(manifest), "grant": grant,
                               "supplements": {lang: digest(b"{}") for lang in update.LANGUAGES}}}
        store(self.root / "sample", sample)
        store(self.root / "diff.json", {"added": [], "removed": [], "protectedBaseline": [], "changesByTank": {}})
        receipt = {"candidate_id": name, "release_id": "wg-release", "recipe": {"sampleSha256": fingerprint(sample), "source_identity": {"input_manifest_sha256": "x"}},
                   "recipe_digest": "recipe", "outputs_manifest_sha256": "out", "field_coverage": {"sha256": "fields"},
                   "pack": {"manifest_sha256": "m", "content_digest": "c"}}
        counters = {"install": 0, "switch": 0, "build": 0}

        def cli(work, tools, command, *args):
            if command == "build":
                counters["build"] += 1
            return {"candidate": candidate, "sample_lock": self.root / "sample", "result_path": self.root / "result"}

        def remote(action, req, archive=None):
            if action == "status":
                return status.copy()
            self.assertEqual(req["isolation"], proof)
            counters["install"] += 1
            counters["switch"] += 1
            status["current"] = {"dataset": name}
            status["published"] = {"key": req["key"], "target": status["current"], "verified": True}
            raise ConnectionError("lost response")

        with ExitStack() as stack:
            stack.enter_context(patch.dict(sys.modules, {"yaml": Mock(safe_load=lambda data: {})}))
            for method in ("reserve", "source", "validate_reuse", "generator_identity"):
                stack.enter_context(patch.object(update, method))
            for method, result in (("implementation", "tools"), ("probe", (manifest, "hash")), ("authorize", grant),
                                   ("fetch", b"{}"), ("verify_candidate", receipt)):
                stack.enter_context(patch.object(update, method, return_value=result))
            stack.enter_context(patch.object(update, "remote", side_effect=remote))
            stack.enter_context(patch.object(update, "cli", side_effect=cli))
            snapshot = stack.enter_context(patch.object(update, "snapshot", return_value=("Data", "x", "version")))
            def run(mode):
                return update.run(Mock(mode=mode, official_build=""), {}, self.root, self.root,
                                  {"distribution": "approved", "plan": 1, "quota_gib": 300})
            proof = {"operation": "b" * 32, "command": "install-candidate", "status": "verified", "default": old,
                     "target": {"dataset": name, "release": "wg-release", "manifest": "m", "content": "c"}}
            isolated = stack.enter_context(patch.object(update, "isolated_install", return_value=proof))
            self.assertEqual(run("dry-run"), "VALIDATED")
            isolated.side_effect = TimeoutError("isolated HTTP")
            with self.assertRaises(TimeoutError):
                run("publish")
            isolated.side_effect = None
            for change in ({"status": "pending"}, {"default": {}},
                           {"target": {**proof["target"], "manifest": "wrong"}},
                           {"target": {**proof["target"], "dataset": "other"}}):
                isolated.return_value = {**proof, **change}
                with self.assertRaisesRegex(ContractError, "isolated HTTP receipt"):
                    run("publish")
            self.assertEqual(counters, {"install": 0, "switch": 0, "build": 1})
            isolated.return_value = proof
            with self.assertRaises(ConnectionError):
                run("publish")
            self.assertEqual(run("publish"), "ALREADY_CURRENT")
            self.assertEqual(run("publish"), "ALREADY_CURRENT")
            self.assertEqual(snapshot.call_count, 1)
            self.assertEqual(isolated.call_count, 7)
            self.assertEqual(counters, {"install": 1, "switch": 1, "build": 1})

    def test_status_is_read_only_and_recovery_is_scoped(self):
        journal = self.root / "journal"
        store(journal, {"operation": "a" * 32})
        control = self.root / "policy"
        store(control, {"enabled": False, "generation": 4})
        with patch.multiple(host, CONTROL=control, JOURNAL=journal, RECEIPTS=self.root, PRIVATE=self.root):
            for phase in ("pending", "verified"):
                if phase == "verified":
                    store(self.root / ("a" * 32 + ".json"), {"status": phase, "operation": "a" * 32})
                before = list(self.root.iterdir())
                for mode in ("check", "dry-run"):
                    with patch.object(update, "remote", return_value=host.status()) as rpc, self.assertRaises(ContractError):
                        update.run(Mock(mode=mode), {}, self.root, self.root, {})
                    rpc.assert_called_once_with("status", {})
                self.assertEqual(before, list(self.root.iterdir()))
                self.assertEqual(host.status()["phase"], phase)
            for action in ("publish", "recover"):
                with self.assertRaises(ContractError):
                    host.capabilities("status", action)
            with self.assertRaises(ContractError):
                host.capabilities("recover", "publish")
            with self.assertRaises(ContractError):
                host.recover({"operation": "b" * 32, "reason": "test"}, 1)
            with patch.object(release, "execute") as recover:
                self.assertEqual(host.recover({"operation": "a" * 32, "reason": "test"}, 1)["status"], "verified")
            recover.assert_called_once()
            self.assertEqual(load(self.root / "audit" / ("a" * 32 + ".json"))["reason"], "test")
            self.assertFalse(load(control)["enabled"])

    def test_reclaim_requires_exclusive_directory_and_verified_bytes(self):
        name = "wg-" + "b" * 64
        (self.root / "datasets").mkdir()
        installed = self.root / "releases" / name
        installed.mkdir(parents=True)
        store(installed / "manifest.json", {"files": []})
        sha = update.sha_file(installed / "manifest.json")
        store(installed / "version.json", {"dataset_id": name[:35], "release": name,
                                           "manifest_sha256": sha, "content_digest": "content"})
        op = {"operation": "a" * 32, "command": "install-candidate", "newRelease": name, "protected": {},
              "default": {"release": "old"}, "stagedDirectory": release.directory_id(installed),
              "target": {"dataset": name[:35], "release": name, "manifest": sha, "content": "content"}}
        verify = Mock()
        release.reclaim_install(self.root, {k: v for k, v in op.items() if k != "stagedDirectory"}, verify)
        self.assertTrue(installed.exists())
        pointer = self.root / "datasets" / "external"
        pointer.symlink_to(installed)
        with self.assertRaisesRegex(ValueError, "referenced"):
            release.reclaim_install(self.root, op, verify)
        pointer.unlink()
        with self.assertRaisesRegex(ValueError, "replaced"):
            release.reclaim_install(self.root, {**op, "stagedDirectory": [0, 0]}, verify)
        verify.assert_not_called()
        with self.assertRaisesRegex(ValueError, "corrupt"):
            release.reclaim_install(self.root, op, Mock(side_effect=ValueError("corrupt")))
        self.assertTrue(installed.exists())
        with patch.object(release.shutil, "rmtree", side_effect=OSError), self.assertRaises(OSError):
            release.reclaim_install(self.root, op, verify)
        discard = self.root / (".wg-discard-" + op["operation"])
        self.assertTrue(discard.is_dir())
        self.assertFalse(installed.exists())
        release.reclaim_install(self.root, op, verify)
        self.assertFalse(discard.exists())
        verify.assert_called_once_with(op["target"])

    def test_commit_uncertainty_and_cleanup_failure(self):
        receipts = self.root / ".wg-receipts"
        receipts.mkdir()
        journal = self.root / ".wg-operation.json"
        op = {"command": "default", "operation": "op"}
        store(journal, op)
        with patch.object(release, "sync_directory", side_effect=OSError), self.assertRaisesRegex(RuntimeError, "COMMIT_UNKNOWN"):
            release.commit(self.root, op)
        self.assertTrue(journal.exists())
        self.assertEqual(load(receipts / "op.json")["status"], "verified")
        with patch.object(Path, "unlink", side_effect=OSError), self.assertRaisesRegex(RuntimeError, "CLEANUP_PENDING"):
            release.commit(self.root, op)
        self.assertTrue(journal.exists())
        for enabled, generation in ((False, 3), (True, 4)):
            with self.assertRaises(ContractError):
                host.forward({"enabled": enabled, "generation": generation}, {"generation": 3})

    def test_archive_rejects_escape_and_links(self):
        for name, kind in (("../escape", tarfile.REGTYPE), ("a", tarfile.SYMTYPE), ("/tmp/abs", tarfile.REGTYPE)):
            with tarfile.open(self.root / "upload", "w") as stream:
                member = tarfile.TarInfo(name)
                member.type = kind
                stream.addfile(member)
            with self.assertRaises(ValueError):
                host.unpack(self.root / "upload", self.root / "unpack")

    def test_budget_protects_pending(self):
        store(self.root / "state/key.json", {"old": {"manifest": "base", "dataset": "D"},
                                            "snapshot": "protected"})
        for name in ("protected", "stale"):
            folder = self.root / "snapshots" / name
            folder.mkdir(parents=True)
            os.utime(folder, (0, 0))
        with self.assertRaises(ContractError):
            reserve(self.root, 1, 0)
        self.assertTrue((self.root / "snapshots/protected").exists())
        self.assertFalse((self.root / "snapshots/stale").exists())
