package com.wotbtools.app

import org.json.JSONObject
import java.util.regex.Pattern

/**
 * Android 版本 manifest（对应 https://wotbtools.com/download/android/version.json）。
 * fail-closed：任何非法字段（sha256 缺失/格式错、apkUrl 缺失、schemaVersion 不支持、
 * 版本字段非法）都视为 manifest/update error，抛异常 → 本地启动继续、该更新不可用，绝不绕过 APK 完整性校验。
 */
data class VersionManifest(
    val schemaVersion: Int,
    val latestVersionCode: Int,
    val latestVersionName: String,
    val minSupportedVersionCode: Int,
    val nativeBridgeVersion: Int,
    val apkUrl: String,
    val sha256: String,
    val publishedAt: String?,
    val releaseNotes: String?,
    val patches: List<Patch> = emptyList(),
    val apkSizeBytes: Long? = null,
    internal val patchDiagnostics: PatchParseDiagnostics = if (patches.isEmpty())
        PatchParseDiagnostics("absent", DeltaReason.legacy_manifest_no_patches.name, null, 0)
    else PatchParseDiagnostics("usable", "usable", patches.size, patches.size),
) {
    /** 只描述一个已签名基础 APK 到当前完整包的直接增量。 */
    data class Patch(
        val fromVersionCode: Int,
        val fromSha256: String,
        val algorithm: String,
        val url: String,
        val sha256: String,
        val size: Long,
    )

    data class PatchParseDiagnostics(
        val state: String,
        val reason: String,
        val advertisedCount: Int?,
        val usableCount: Int,
    )

    companion object {
        private const val SUPPORTED_SCHEMA = 1
        private const val MAX_PATCHES = 32
        private const val MAX_SAFE_SIZE = 9_007_199_254_740_991L
        internal const val SUPPORTED_PATCH_ALGORITHM = "xdelta3-vcdiff"
        private val SHA256 = Pattern.compile("^[0-9a-fA-F]{64}$")

        fun fromJson(json: String): VersionManifest {
            val o = JSONObject(json)
            if (integer(o, "schemaVersion") != SUPPORTED_SCHEMA) {
                throw IllegalArgumentException("unsupported schemaVersion")
            }
            val latestCode = integer(o, "latestVersionCode")
            val minSupported = integer(o, "minSupportedVersionCode")
            val nativeBridge = integer(o, "nativeBridgeVersion")
            val latestName = text(o, "latestVersionName")
            val apkUrl = text(o, "apkUrl")
            val sha256 = text(o, "sha256")
            val parsedUrl = try { java.net.URI(apkUrl) } catch (_: java.net.URISyntaxException) {
                throw IllegalArgumentException("invalid version manifest")
            }
            if (latestCode < 0 || minSupported < 0 || minSupported > latestCode || nativeBridge < 0 || latestName.isBlank()
                || parsedUrl.scheme != "https" || parsedUrl.host.isNullOrBlank() || !SHA256.matcher(sha256).matches()
            ) {
                throw IllegalArgumentException("invalid version manifest")
            }
            val apkSize = positiveSize(o.opt("apkSizeBytes"))
            val (patches, diagnostics) = parsePatches(o, latestCode, apkSize)
            return VersionManifest(
                schemaVersion = SUPPORTED_SCHEMA,
                latestVersionCode = latestCode,
                latestVersionName = latestName,
                minSupportedVersionCode = minSupported,
                nativeBridgeVersion = nativeBridge,
                apkUrl = apkUrl,
                sha256 = sha256,
                publishedAt = optionalText(o, "publishedAt"),
                releaseNotes = optionalText(o, "releaseNotes"),
                patches = patches,
                patchDiagnostics = diagnostics,
                apkSizeBytes = apkSize,
            )
        }

        /** optInt/optString 会把小数和字符串静默转换；发布策略必须来自真实整数与字符串字段。 */
        private fun integer(json: JSONObject, key: String): Int = when (val value = json.opt(key)) {
            is Int -> value
            is Long -> value.takeIf { it in Int.MIN_VALUE.toLong()..Int.MAX_VALUE.toLong() }?.toInt()
                ?: throw IllegalArgumentException("invalid version manifest")
            else -> throw IllegalArgumentException("invalid version manifest")
        }

        private fun text(json: JSONObject, key: String): String = json.opt(key) as? String
            ?: throw IllegalArgumentException("invalid version manifest")

        private fun optionalText(json: JSONObject, key: String): String? =
            if (!json.has(key) || json.isNull(key)) null else text(json, key).takeIf { it.isNotBlank() }

        private fun positiveSize(value: Any?): Long? = when (value) {
            is Int -> value.toLong()
            is Long -> value
            else -> null
        }?.takeIf { it in 1..MAX_SAFE_SIZE }

        /** 增量是可选优化；元数据非法或基础版本有歧义时只禁用增量，保留完整包。 */
        private fun parsePatches(json: JSONObject, latestCode: Int, targetSize: Long?):
            Pair<List<Patch>, PatchParseDiagnostics> {
            val array = json.opt("patches") as? org.json.JSONArray
            val count = array?.length()
            fun disabled(reason: String, state: String = "rejected"): Pair<List<Patch>, PatchParseDiagnostics> =
                emptyList<Patch>() to PatchParseDiagnostics(state, reason, count, 0)
            if (!json.has("patches")) return disabled(DeltaReason.legacy_manifest_no_patches.name, "absent")
            if (array == null) return disabled(DeltaReason.invalid_patch_list.name)
            if (array.length() == 0) return disabled(DeltaReason.manifest_full_only.name, "empty")
            if (array.length() > MAX_PATCHES) return disabled(DeltaReason.too_many_patches.name)
            if (targetSize == null) return disabled(if (json.has("apkSizeBytes")) DeltaReason.invalid_target_size.name else DeltaReason.missing_target_size.name)
            val result = ArrayList<Patch>(array.length())
            val seen = HashSet<Int>()
            for (i in 0 until array.length()) {
                val entry = array.opt(i) as? JSONObject ?: return disabled(DeltaReason.invalid_patch_entry.name)
                val code = try { integer(entry, "fromVersionCode") } catch (_: IllegalArgumentException) {
                    return disabled(DeltaReason.invalid_base_code.name)
                }
                if (code < 0 || code >= latestCode) return disabled(DeltaReason.invalid_base_code.name)
                if (!seen.add(code)) return disabled(DeltaReason.duplicate_base.name)
                val fromSha = entry.opt("fromSha256") as? String
                val patchSha = entry.opt("sha256") as? String
                if (fromSha == null || patchSha == null || !SHA256.matcher(fromSha).matches() ||
                    !SHA256.matcher(patchSha).matches()) return disabled(DeltaReason.invalid_patch_sha.name)
                val algorithm = entry.opt("algorithm") as? String
                if (algorithm != SUPPORTED_PATCH_ALGORITHM) return disabled(DeltaReason.unsupported_algorithm.name)
                val url = entry.opt("url") as? String ?: return disabled(DeltaReason.invalid_patch_url.name)
                val uri = try { java.net.URI(url) } catch (_: java.net.URISyntaxException) { return disabled(DeltaReason.invalid_patch_url.name) }
                if (uri.scheme != "https" || uri.host.isNullOrBlank() || uri.userInfo != null)
                    return disabled(DeltaReason.invalid_patch_url.name)
                val size = positiveSize(entry.opt("size")) ?: return disabled(DeltaReason.invalid_patch_size.name)
                result.add(Patch(code, fromSha, algorithm, url, patchSha, size))
            }
            return result to PatchParseDiagnostics("usable", "usable", count, result.size)
        }
    }
}
