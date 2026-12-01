package com.wotbtools.app

import android.os.SystemClock
import android.util.Log
import org.json.JSONObject

internal enum class DeltaReason {
    legacy_manifest_no_patches, manifest_full_only, invalid_patch_list, too_many_patches,
    missing_target_size, invalid_target_size, invalid_patch_entry, invalid_base_code,
    duplicate_base, invalid_patch_sha, unsupported_algorithm, invalid_patch_url, invalid_patch_size,
    fallback_full_retry, target_size_unsupported, unsupported_split, installed_code_unavailable,
    no_patch_for_base, patch_too_large, source_dir_unavailable, base_unreadable, base_read_failed,
    base_hash_mismatch, size_overflow, private_storage_unavailable, insufficient_private_space,
    external_storage_unavailable, insufficient_external_space, delta_selected;

    companion object {
        private val names = entries.associateBy { it.name }
        fun known(value: String?): String? = names[value]?.name
    }
}

/** Local logcat only. The validated task UUID identifies one download, never an installation. */
internal object UpdateDiagnostics {
    fun record(event: String, task: ApkUpdater.Task, reason: String? = null, detail: String? = null,
               downloaded: Long? = null, decision: DeltaSelection? = null, observedCode: Int? = null) {
        try {
            val data = JSONObject().put("event", event).put("task", task.token)
                .put("elapsedRealtimeMs", SystemClock.elapsedRealtime())
                .put("packageType", task.packageType).put("targetCode", task.versionCode)
                .put("baseCode", decision?.patch?.fromVersionCode ?: task.baseVersionCode)
                .put("fullBytes", decision?.manifest?.apkSizeBytes ?: task.targetSize)
                .put("patchBytes", decision?.patch?.size ?: task.patchSize)
                .put("reason", reason).put("detailReason", detail).put("downloadedBytes", downloaded)
                .put("observedInstalledCode", observedCode)
            if (decision != null) {
                val parse = decision.manifest.patchDiagnostics
                data.put("parseState", parse.state).put("parseReason", parse.reason)
                    .put("advertisedCount", parse.advertisedCount).put("usableCount", parse.usableCount)
                    .put("installedCode", decision.installedCode).put("baseHashMatched", decision.hashMatched)
                    .put("hashMs", decision.hashMs).put("elapsedMs", decision.elapsedMs)
                    .put("requiredBytes", decision.requiredBytes).put("privateAvailableBytes", decision.privateBytes)
                    .put("externalAvailableBytes", decision.externalBytes)
            }
            Log.i("WotbUpdate", "update_delta " + data)
        } catch (_: Exception) { /* Diagnostics must never change a download or its recovery. */ }
    }

    fun phase(task: ApkUpdater.Task, phase: String, publish: (String) -> Unit) {
        record("verification_phase", task, phase)
        publish(phase)
    }

    fun terminal(task: ApkUpdater.Task, reason: String, report: ApkUpdater.Report?) {
        val event = when {
            reason == "patchDownloadFailed" -> "delta_download_terminal"
            reason == "patchApplyFailed" -> "delta_apply_terminal"
            reason == "hashMismatch" || report?.state == "verifying" -> "delta_verify_terminal"
            else -> "delta_reconcile_terminal"
        }
        record(event, task, reason, if (reason == "patchDownloadFailed") report?.reason else null, report?.payloadBytes)
    }
}
