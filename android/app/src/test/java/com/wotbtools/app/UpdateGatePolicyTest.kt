package com.wotbtools.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class UpdateGatePolicyTest {
    private fun download(state: String, reason: String? = null) =
        UpdateDownloadSnapshot(state = state, failureReason = reason)

    @Test fun primaryButtonStaysDisabledWhileARegularDownloadIsActive() {
        for (state in listOf("queued", "downloading", "verifying")) {
            assertFalse(state, UpdateGatePolicy.updatePrimaryEnabled(download(state), false))
        }
        assertFalse(UpdateGatePolicy.updatePrimaryEnabled(download("paused", "waitingNetwork"), false))
        assertFalse(UpdateGatePolicy.updatePrimaryEnabled(download("paused", "waitingWifi"), false))
        assertFalse(UpdateGatePolicy.updatePrimaryEnabled(download("ready"), true))
    }

    @Test fun pausedRetryAndUnknownPausesAllowExplicitRestart() {
        for (reason in listOf("waitingRetry", "pausedUnknown")) {
            val paused = download("paused", reason)
            assertTrue(reason, UpdateGatePolicy.updatePrimaryEnabled(paused, false))
            assertEquals(R.string.update_retry, UpdateGatePolicy.updatePrimaryLabel(paused))
        }
    }

    @Test fun unsupportedArtifactKeepsReplacementShortcut() {
        val stale = download("ready", "unsupportedArtifact")
        assertTrue(UpdateGatePolicy.updatePrimaryEnabled(stale, false))
        assertEquals(R.string.update_replace_download, UpdateGatePolicy.updatePrimaryLabel(stale))
    }

    @Test fun labelsMatchNonPausedStates() {
        assertEquals(R.string.update_install, UpdateGatePolicy.updatePrimaryLabel(download("ready")))
        assertEquals(R.string.update_retry, UpdateGatePolicy.updatePrimaryLabel(download("downloadFailed", "network")))
        assertEquals(R.string.update_retry, UpdateGatePolicy.updatePrimaryLabel(download("verifyFailed", "hashMismatch")))
        assertEquals(R.string.update_allow_install, UpdateGatePolicy.updatePrimaryLabel(download("installPermissionRequired")))
        assertEquals(R.string.update_now, UpdateGatePolicy.updatePrimaryLabel(download("idle")))
    }
}
