package com.wotbtools.app

import android.content.Context
import android.os.Environment
import android.os.SystemClock
import java.io.File

/** Only data measured while making this decision. Unknown inputs stay absent. */
internal class DeltaSelection(val manifest: VersionManifest) {
    var installedCode: Int? = null
    var patch: VersionManifest.Patch? = null
    var hashMatched: Boolean? = null
    var hashMs: Long? = null
    var requiredBytes: Long? = null
    var privateBytes: Long? = null
    var externalBytes: Long? = null
    private val started = SystemClock.elapsedRealtime()
    var elapsedMs = 0L
        private set

    fun decide(full: ApkUpdater.Task, context: Context, forceFullRetry: Boolean,
               hash: (File) -> String, privateSpace: () -> Long,
               externalSpace: () -> Long? = { context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)?.usableSpace }): ApkUpdater.Task {
        fun result(task: ApkUpdater.Task, reason: String): ApkUpdater.Task {
            elapsedMs = SystemClock.elapsedRealtime() - started
            return task.copy(selectionReason = reason)
        }
        fun full(reason: String) = result(full, reason)
        if (forceFullRetry) return result(full.copy(fallback = true), DeltaReason.fallback_full_retry.name)
        val parsed = manifest.patchDiagnostics
        val target = manifest.apkSizeBytes ?: return full(if (parsed.state == "usable") DeltaReason.missing_target_size.name else parsed.reason)
        if (target > Int.MAX_VALUE) return full(DeltaReason.target_size_unsupported.name)
        val info = context.applicationInfo
        if (!info.splitSourceDirs.isNullOrEmpty()) return full(DeltaReason.unsupported_split.name)
        @Suppress("DEPRECATION")
        val code = try { context.packageManager.getPackageInfo(context.packageName, 0).versionCode }
            catch (_: Exception) { return full(DeltaReason.installed_code_unavailable.name) }
        installedCode = code
        val candidate = manifest.patches.singleOrNull { it.fromVersionCode == code }
            ?: return full(if (parsed.state == "usable") DeltaReason.no_patch_for_base.name else parsed.reason)
        patch = candidate
        if (candidate.algorithm != VersionManifest.SUPPORTED_PATCH_ALGORITHM) return full(DeltaReason.unsupported_algorithm.name)
        if (candidate.size > target / ApkUpdater.MAX_DELTA_RATIO_DENOMINATOR) return full(DeltaReason.patch_too_large.name)
        val base = File(info.sourceDir ?: return full(DeltaReason.source_dir_unavailable.name))
        try {
            if (!base.isFile || !base.canRead()) return full(DeltaReason.base_unreadable.name)
            val hashStart = SystemClock.elapsedRealtime()
            try { hashMatched = candidate.fromSha256.equals(hash(base), true) }
            finally { hashMs = SystemClock.elapsedRealtime() - hashStart }
        } catch (_: Exception) { return full(DeltaReason.base_read_failed.name) }
        if (hashMatched != true) return full(DeltaReason.base_hash_mismatch.name)
        val needed = try { Math.addExact(target, Math.multiplyExact(candidate.size, 2)) }
            catch (_: ArithmeticException) { return full(DeltaReason.size_overflow.name) }
        requiredBytes = needed
        val available = try { privateSpace() } catch (_: Exception) { return full(DeltaReason.private_storage_unavailable.name) }
        privateBytes = available
        if (available < needed) return full(DeltaReason.insufficient_private_space.name)
        val external = try { externalSpace() } catch (_: Exception) { null } ?: return full(DeltaReason.external_storage_unavailable.name)
        externalBytes = external
        if (external < needed) return full(DeltaReason.insufficient_external_space.name)
        return result(full.copy(packageType = "delta", patchUrl = candidate.url, patchSha256 = candidate.sha256,
            patchSize = candidate.size, baseSha256 = candidate.fromSha256, baseVersionCode = candidate.fromVersionCode,
            targetSize = target), DeltaReason.delta_selected.name)
    }
}
