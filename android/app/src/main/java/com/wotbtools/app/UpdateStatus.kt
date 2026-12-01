package com.wotbtools.app

import android.app.DownloadManager
import org.json.JSONObject

/** 系统可以无限期暂停下载；仅这些原因允许显式放弃旧任务并重新入队。 */
internal fun restartablePausedDownload(state: String, failureReason: String?): Boolean =
    state == "paused" && failureReason in setOf("waitingRetry", "pausedUnknown")

/** 将系统下载状态/原因映射为 UI 与桥接层共用的稳定失败原因。 */
internal fun downloadFailureReason(status: Int, code: Int): String? = when (status) {
    DownloadManager.STATUS_PAUSED -> when (code) {
        DownloadManager.PAUSED_WAITING_FOR_NETWORK -> "waitingNetwork"
        DownloadManager.PAUSED_WAITING_TO_RETRY -> "waitingRetry"
        DownloadManager.PAUSED_QUEUED_FOR_WIFI -> "waitingWifi"
        else -> "pausedUnknown"
    }
    DownloadManager.STATUS_FAILED -> when (code) {
        DownloadManager.ERROR_INSUFFICIENT_SPACE -> "insufficientStorage"
        DownloadManager.ERROR_DEVICE_NOT_FOUND -> "storageUnavailable"
        DownloadManager.ERROR_FILE_ERROR, DownloadManager.ERROR_FILE_ALREADY_EXISTS -> "fileIo"
        DownloadManager.ERROR_CANNOT_RESUME -> "cannotResume"
        DownloadManager.ERROR_HTTP_DATA_ERROR -> "network"
        DownloadManager.ERROR_UNHANDLED_HTTP_CODE, DownloadManager.ERROR_TOO_MANY_REDIRECTS -> "http"
        in 400..599 -> "http"
        else -> "unknown"
    }
    else -> null
}

internal fun ApkUpdater.Task.snapshot(state: String, bytes: Long?, total: Long?, reason: String?,
                                      minSupportedCode: Int?): UpdateDownloadSnapshot {
    val unsupported = minSupportedCode != null && versionCode < minSupportedCode
    val displayedState = if (packageType == "delta" && state == "downloading") "downloadingDelta" else state
    return UpdateDownloadSnapshot(token, versionName, versionCode, displayedState, bytes, total,
        if (bytes != null && total != null && total > 0) ((bytes.toDouble() / total * 100).toInt().coerceIn(0, 100)) else null,
        if (unsupported) "unsupportedArtifact" else reason, packageType)
}

internal data class UpdateDownloadSnapshot(
    val taskToken: String? = null,
    val versionName: String? = null,
    val versionCode: Int? = null,
    val state: String = "idle",
    val downloadedBytes: Long? = null,
    val totalBytes: Long? = null,
    val progressPercent: Int? = null,
    val failureReason: String? = null,
    val packageType: String? = null,
) {
    fun canRestartDownload(): Boolean = restartablePausedDownload(state, failureReason)

    fun toJson(): JSONObject = JSONObject()
        .put("taskToken", taskToken ?: JSONObject.NULL)
        .put("versionName", versionName ?: JSONObject.NULL)
        .put("versionCode", versionCode ?: JSONObject.NULL)
        .put("state", state)
        .put("downloadedBytes", downloadedBytes ?: JSONObject.NULL)
        .put("totalBytes", totalBytes ?: JSONObject.NULL)
        .put("progressPercent", progressPercent ?: JSONObject.NULL)
        .put("failureReason", failureReason ?: JSONObject.NULL)
        .put("packageType", packageType ?: JSONObject.NULL)
}

internal data class UpdateStatus(
    val revision: Long = 0,
    val manifest: VersionManifest? = null,
    val checkState: String = "idle",
    val checkFailureReason: String? = null,
    val optionalPromptSuppressed: Boolean = false,
    val download: UpdateDownloadSnapshot = UpdateDownloadSnapshot(),
)

internal fun UpdateStatus.toBridgeJson(state: String, currentVersionName: String, currentVersionCode: Int): JSONObject {
    return JSONObject()
        .put("revision", this.revision)
        .put("state", state)
        .put("checkState", this.checkState)
        .put("checkFailureReason", this.checkFailureReason ?: JSONObject.NULL)
        .put("currentVersionName", currentVersionName)
        .put("currentVersionCode", currentVersionCode)
        .put("latestVersionName", manifest?.latestVersionName ?: JSONObject.NULL)
        .put("latestVersionCode", manifest?.latestVersionCode ?: JSONObject.NULL)
        .put("minSupportedVersionCode", manifest?.minSupportedVersionCode ?: JSONObject.NULL)
        .put("publishedAt", manifest?.publishedAt ?: JSONObject.NULL)
        .put("releaseNotes", manifest?.releaseNotes ?: JSONObject.NULL)
        .put("optionalPromptSuppressed", this.optionalPromptSuppressed)
        .put("download", this.download.toJson())
}
