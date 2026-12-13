package com.wotbtools.app

import org.json.JSONObject
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], manifest = Config.NONE)
class VersionManifestTest {
    private fun valid() = JSONObject()
        .put("schemaVersion", 1).put("latestVersionCode", 3028000)
        .put("latestVersionName", "3.28.0").put("minSupportedVersionCode", 3017007)
        .put("nativeBridgeVersion", 3).put("apkUrl", "https://wotbtools.com/download/android/update.apk")
        .put("sha256", "a".repeat(64))

    private fun patch() = JSONObject()
        .put("fromVersionCode", 3027000)
        .put("fromSha256", "b".repeat(64))
        .put("algorithm", "xdelta3-vcdiff")
        .put("url", "https://wotbtools.com/download/android/update.patch")
        .put("sha256", "c".repeat(64))
        .put("size", 12345678)

    @Test fun additivePatchesPreserveLegacyFullManifestAndExposeValidDirectPatch() {
        val original = VersionManifest.fromJson(valid().toString())
        assertTrue(original.patches.isEmpty())
        val candidate = VersionManifest.fromJson(valid().put("apkSizeBytes", 203738834)
            .put("patches", JSONArray().put(patch())).toString())
        assertEquals(original.apkUrl, candidate.apkUrl)
        assertEquals(original.sha256, candidate.sha256)
        assertEquals(1, candidate.patches.size)
        assertEquals(3027000, candidate.patches.single().fromVersionCode)
        assertEquals("b".repeat(64), candidate.patches.single().fromSha256)
        assertEquals("xdelta3-vcdiff", candidate.patches.single().algorithm)
        assertEquals(12345678L, candidate.patches.single().size)
        assertEquals(203738834L, candidate.apkSizeBytes)
    }

    @Test fun malformedOrAmbiguousPatchMetadataNeverDisablesFullUpdate() {
        val bad = listOf(
            patch().put("fromVersionCode", 3028000),
            patch().put("fromVersionCode", "3027000"),
            patch().put("fromVersionCode", -1),
            patch().put("fromSha256", "bad"),
            patch().put("sha256", "bad"),
            patch().put("url", "http://example.invalid/patch"),
            patch().put("url", "https://user@example.invalid/patch"),
            patch().put("algorithm", "unknown"),
            patch().put("size", 0),
            patch().put("size", 1.5),
            patch().put("size", "123"),
        )
        val original = VersionManifest.fromJson(valid().toString())
        for (entry in bad) {
            val parsed = VersionManifest.fromJson(valid().put("apkSizeBytes", 203738834)
                .put("patches", JSONArray().put(entry)).toString())
            assertTrue(entry.toString(), parsed.patches.isEmpty())
            assertEquals(original.apkUrl, parsed.apkUrl)
            assertEquals(original.sha256, parsed.sha256)
        }
        for (value in listOf(JSONObject.NULL, "invalid", JSONArray().put(patch()).put(patch()),
            JSONArray().put(patch()).put("invalid"), JSONArray().apply { repeat(33) { put(patch()) } })) {
            val parsed = VersionManifest.fromJson(valid().put("apkSizeBytes", 203738834).put("patches", value).toString())
            assertTrue(parsed.patches.isEmpty())
            assertEquals(original.apkUrl, parsed.apkUrl)
        }
    }

    @Test fun malformedPatchAtAnyPositionRejectsTheWholeList() {
        for (badIndex in listOf(0, 1, 3)) {
            for ((field, value) in listOf("sha256" to "invalid", "url" to "http://invalid.example",
                "algorithm" to "other", "size" to 0)) {
                val patches = JSONArray()
                repeat(4) { index ->
                    val item = patch().put("fromVersionCode", 3027000 + index)
                    patches.put(if (index == badIndex) item.put(field, value) else item)
                }
                assertTrue(VersionManifest.fromJson(valid().put("apkSizeBytes", 203738834)
                    .put("patches", patches).toString()).patches.isEmpty())
            }
        }
    }

    @Test fun missingOrInvalidFullSizeDisablesOnlyDelta() {
        val original = VersionManifest.fromJson(valid().toString())
        for (size in listOf(JSONObject.NULL, 0, -1, 1.5, "100", 9_007_199_254_740_992L)) {
            val parsed = VersionManifest.fromJson(valid().put("patches", JSONArray().put(patch()))
                .put("apkSizeBytes", size).toString())
            assertNull(parsed.apkSizeBytes)
            assertTrue(parsed.patches.isEmpty())
            assertEquals(original.sha256, parsed.sha256)
        }
        val missing = VersionManifest.fromJson(valid().put("patches", JSONArray().put(patch())).toString())
        assertNull(missing.apkSizeBytes)
        assertTrue(missing.patches.isEmpty())
    }

    @Test fun distinguishesAbsentEmptyRejectedAndUsableWithoutKeepingPartialPatchSets() {
        fun diagnostics(raw: JSONObject) = VersionManifest.fromJson(raw.toString()).patchDiagnostics
        fun withList(value: Any) = valid().put("apkSizeBytes", 200000000).put("patches", value)
        assertEquals(VersionManifest.PatchParseDiagnostics("absent", "legacy_manifest_no_patches", null, 0), diagnostics(valid()))
        assertEquals(VersionManifest.PatchParseDiagnostics("empty", "manifest_full_only", 0, 0),
            diagnostics(withList(JSONArray())))
        assertEquals(VersionManifest.PatchParseDiagnostics("usable", "usable", 1, 1),
            diagnostics(withList(JSONArray().put(patch()))))
        for ((json, reason) in listOf(
            valid().put("patches", JSONArray().put(patch())) to "missing_target_size",
            withList(JSONArray().put(patch())).put("apkSizeBytes", 0) to "invalid_target_size",
            withList("invalid") to "invalid_patch_list",
            withList(JSONArray().apply { repeat(33) { put(patch()) } }) to "too_many_patches",
            withList(JSONArray().put(patch()).put(patch())) to "duplicate_base",
            withList(JSONArray().put(patch()).put(false)) to "invalid_patch_entry",
            withList(JSONArray().put(patch().put("fromVersionCode", -1))) to "invalid_base_code",
            withList(JSONArray().put(patch().put("algorithm", "unsupported"))) to "unsupported_algorithm",
            withList(JSONArray().put(patch().put("sha256", "bad"))) to "invalid_patch_sha",
            withList(JSONArray().put(patch().put("url", "secret input"))) to "invalid_patch_url",
            withList(JSONArray().put(patch().put("size", "12"))) to "invalid_patch_size",
        )) {
            val result = diagnostics(json)
            assertEquals(reason, result.reason)
            assertEquals("rejected", result.state)
            assertEquals(0, result.usableCount)
            assertEquals((json.opt("patches") as? JSONArray)?.length(), result.advertisedCount)
        }
    }

    @Test fun rejectsUnsatisfiableFloorAndMalformedIntegrity() {
        for ((key, value) in listOf(
            "minSupportedVersionCode" to 3028001, "latestVersionCode" to -1,
            "sha256" to "", "sha256" to "g".repeat(64),
            "apkUrl" to "http://example.com/update.apk", "schemaVersion" to 2
        )) {
            assertThrows(IllegalArgumentException::class.java) {
                VersionManifest.fromJson(valid().put(key, value).toString())
            }
        }
    }

    @Test fun policyAndSchemaNeverCoerceFractionsNumericStringsOrOverflowingIntegers() {
        for (key in listOf("schemaVersion", "latestVersionCode", "minSupportedVersionCode", "nativeBridgeVersion")) {
            for (value in listOf(1.5, "1", JSONObject.NULL, true, Int.MAX_VALUE.toLong() + 1)) {
                assertThrows("$key=$value", IllegalArgumentException::class.java) {
                    VersionManifest.fromJson(valid().put(key, value).toString())
                }
            }
            assertThrows("missing $key", IllegalArgumentException::class.java) {
                VersionManifest.fromJson(valid().apply { remove(key) }.toString())
            }
        }
    }

    @Test fun requiredTextAndOptionalMetadataRejectNonStringProducerShapes() {
        for (key in listOf("latestVersionName", "apkUrl", "sha256", "publishedAt", "releaseNotes")) {
            assertThrows("$key is not a string", IllegalArgumentException::class.java) {
                VersionManifest.fromJson(valid().put(key, 123).toString())
            }
        }
        assertThrows(IllegalArgumentException::class.java) {
            VersionManifest.fromJson(valid().put("apkUrl", "https://").toString())
        }
    }

    @Test fun optionalMetadataUsesNullInsteadOfLiteralNullAndSupportsFloorAtLatest() {
        val manifest = VersionManifest.fromJson(valid()
            .put("minSupportedVersionCode", 3028000)
            .put("publishedAt", JSONObject.NULL).put("releaseNotes", "").toString())
        assertEquals(manifest.latestVersionCode, manifest.minSupportedVersionCode)
        assertNull(manifest.publishedAt)
        assertNull(manifest.releaseNotes)
    }
}
