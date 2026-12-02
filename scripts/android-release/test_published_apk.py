"""Regression checks for the current-release and 5.6.1 archive repair targets."""
import unittest
from unittest.mock import patch

import published_apk as apk


class PublishedIdentityTests(unittest.TestCase):
    def setUp(self):
        manifest = apk.ARCHIVE_5_6_1
        self.staging = {
            "versionName": "5.6.1", "versionCode": 5006001, "tag": "android-v5.6.1",
            "apkName": "wotbtools-android-v5.6.1.apk", "apkUrl": manifest["apkUrl"],
            "apkSizeBytes": manifest["apkSizeBytes"], "sha256": manifest["sha256"],
            "sourceSha": manifest["sourceSha"],
        }

    def test_archive_reads_only_the_fixed_staging_record(self):
        with patch.object(apk, "read_record", return_value=self.staging) as read, \
                patch.object(apk.subprocess, "check_output", return_value=self.staging["sourceSha"]) as git:
            result = apk.published_identity("5.6.1", "archive-5.6.1")
        read.assert_called_once_with("wotbtools-android-v5.6.1.staging.json")
        git.assert_called_once_with(["git", "rev-parse", "--verify", "refs/tags/android-v5.6.1^{commit}"], text=True)
        self.assertEqual(result["size"], 210230768)

    def test_archive_rejects_mismatched_release_evidence(self):
        for field, wrong in (("sha256", "0" * 64), ("apkSizeBytes", 7220), ("sourceSha", "0" * 40)):
            with self.subTest(field=field), patch.object(apk, "read_record", return_value=self.staging | {field: wrong}), \
                    patch.object(apk.subprocess, "check_output", return_value=self.staging["sourceSha"]):
                with self.assertRaises(ValueError):
                    apk.published_identity("5.6.1", "archive-5.6.1")
        with patch.object(apk, "read_record", return_value=self.staging), \
                patch.object(apk.subprocess, "check_output", return_value="0" * 40):
            with self.assertRaises(ValueError):
                apk.published_identity("5.6.1", "archive-5.6.1")

    def test_current_still_rejects_historical_versions(self):
        with patch.object(apk, "read_record", return_value={"latestVersionName": "5.11.0"}) as read:
            with self.assertRaises(ValueError):
                apk.published_identity("5.6.1")
        read.assert_called_once_with("version.json")

    def test_other_archive_requests_fail_before_fetch(self):
        for version, target in (("5.11.0", "archive-5.6.1"), ("5.6.1", "archive-any")):
            with self.subTest(version=version, target=target), patch.object(apk, "read_record") as read:
                with self.assertRaises(ValueError):
                    apk.published_identity(version, target)
                read.assert_not_called()


if __name__ == "__main__":
    unittest.main()
