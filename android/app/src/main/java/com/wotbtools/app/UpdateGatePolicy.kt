package com.wotbtools.app

/** 更新入口的纯策略：哪些下载状态占用按钮、何时允许显式替换或重下。 */
internal object UpdateGatePolicy {
    private val activeDownloadStates = setOf(
        "selectingPackage", "queued", "downloading", "downloadingDelta", "paused", "verifying",
        "verifyingDelta", "applyingDelta", "verifyingTargetApk", "fallbackFull", "installRequested",
    )

    fun updatePrimaryEnabled(download: UpdateDownloadSnapshot, preparingInstall: Boolean): Boolean {
        val active = download.state in activeDownloadStates
        val replacement = download.failureReason == "unsupportedArtifact" || download.canRestartDownload()
        return (!active || replacement) && !preparingInstall
    }

    fun updatePrimaryLabel(download: UpdateDownloadSnapshot): Int = when {
        download.failureReason == "unsupportedArtifact" -> R.string.update_replace_download
        download.canRestartDownload() -> R.string.update_retry
        download.state == "installPermissionRequired" -> R.string.update_allow_install
        download.state in setOf("ready", "installRequestFailed") -> R.string.update_install
        download.state in setOf("downloadFailed", "verifyFailed") -> R.string.update_retry
        else -> R.string.update_now
    }
}
