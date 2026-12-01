package com.wotbtools.app

import android.app.DownloadManager
import android.content.Context
import android.content.ContextWrapper
import android.content.SharedPreferences
import android.os.Environment
import android.os.Looper
import java.io.File
import java.security.MessageDigest
import java.util.ArrayDeque
import java.util.concurrent.Executor
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.shadow.api.Shadow
import org.robolectric.shadows.ShadowDownloadManager
import org.robolectric.shadows.ShadowLog

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class DeltaUpdateCoordinatorTest {
    @Implements(DownloadManager::class)
    class EnqueueFailureShadow : ShadowDownloadManager() {
        var refuse = false
        @Implementation
        protected override fun enqueue(request: DownloadManager.Request): Long {
            if (refuse) throw IllegalStateException("injected enqueue failure")
            return super.enqueue(request)
        }
    }

    private class QueueExecutor : Executor {
        private val tasks = ArrayDeque<Runnable>()
        override fun execute(command: Runnable) { tasks.add(command) }
        fun drain() { while (tasks.isNotEmpty()) tasks.removeFirst().run() }
    }

    private lateinit var context: Context
    private lateinit var manager: DownloadManager
    private lateinit var downloads: ShadowDownloadManager
    private var originalSource: String? = null
    private lateinit var base: File
    private var installed = 0
    private val state = QueueExecutor()
    private val io = QueueExecutor()

    @Before fun setup() {
        context = RuntimeEnvironment.getApplication()
        @Suppress("DEPRECATION")
        shadowOf(context.packageManager).getInternalMutablePackageInfo(context.packageName).versionCode = 3027002
        originalSource = context.applicationInfo.sourceDir
        context.getSharedPreferences("android-updates", Context.MODE_PRIVATE).edit().clear().commit()
        ShadowDownloadManager.reset()
        manager = context.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
        downloads = Shadow.extract(manager)
        base = File(context.cacheDir, "delta-coordinator-base.apk").apply { writeText("installed base fixture") }
        context.applicationInfo.sourceDir = base.path
        @Suppress("DEPRECATION")
        installed = context.packageManager.getPackageInfo(context.packageName, 0).versionCode
    }

    @After fun cleanup() { context.applicationInfo.sourceDir = originalSource }

    private fun sha(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes)
        .joinToString("") { "%02x".format(it) }

    private fun manifest(baseHash: String = sha(base.readBytes()), patchSize: Long = 100): VersionManifest {
        val patch = VersionManifest.Patch(installed, baseHash, "xdelta3-vcdiff",
            "https://example.invalid/update.delta", sha(byteArrayOf(1, 2)), patchSize)
        return VersionManifest(1, 4000000, "4.0.0", 4000000, 3,
            "https://example.invalid/update.apk", "a".repeat(64), null, null,
            patches = listOf(patch), apkSizeBytes = 1000)
    }

    private fun finish() {
        repeat(5) { state.drain(); io.drain(); state.drain(); shadowOf(Looper.getMainLooper()).idle() }
    }

    private fun coordinator(manifest: VersionManifest, updater: ApkUpdater? = null): UpdateCoordinator =
        UpdateCoordinator(context, 3027002, "3.27.2", { StartupGate.Result.Ok(manifest) }, state, io, updater)

    private fun start(manifest: VersionManifest, updater: ApkUpdater? = null): Pair<UpdateCoordinator, ApkUpdater.Task> {
        val coordinator = coordinator(manifest, updater)
        coordinator.refresh(true)
        finish()
        var accepted = false
        coordinator.beginDownload(4000000) { accepted = it }
        state.drain(); io.drain(); state.drain()
        ApkUpdater(context).loadTask()?.let { request(it).status = DownloadManager.STATUS_PENDING }
        finish()
        assertTrue(accepted)
        return coordinator to ApkUpdater(context).loadTask()!!
    }

    private fun request(task: ApkUpdater.Task): ShadowDownloadManager.ShadowRequest =
        Shadow.extract(downloads.getRequest(task.downloadId!!))

    private fun events(task: ApkUpdater.Task): List<JSONObject> = ShadowLog.getLogsForTag("WotbUpdate")
        .map { it.msg }.filter { it.startsWith("update_delta ") }
        .map { JSONObject(it.removePrefix("update_delta ")) }.filter { it.getString("task") == task.token }

    @Test fun selectionRecordsOnlyReachedChecksAndOneDecisionPerNewTask() {
        val update = manifest()
        val full = ApkUpdater.Task(java.util.UUID.randomUUID().toString(), update.latestVersionCode,
            update.latestVersionName, update.sha256, update.apkUrl)
        fun select(candidate: VersionManifest = update, device: Context = context, hash: (File) -> String = { sha(it.readBytes()) },
                   privateSpace: () -> Long = { 1200L }, externalSpace: () -> Long? = { 1200L }): Pair<String?, DeltaSelection> {
            val decision = DeltaSelection(candidate)
            val selected = decision.decide(full, device, false, hash, privateSpace, externalSpace)
            return selected.selectionReason to decision
        }
        val (match, metrics) = select()
        assertEquals("delta_selected", match)
        assertEquals(1200L, metrics.requiredBytes)
        assertEquals(true, metrics.hashMatched)
        assertEquals("base_hash_mismatch", select(hash = { "b".repeat(64) }).first)
        assertEquals("base_read_failed", select(hash = { throw java.io.IOException() }).first)
        assertEquals("insufficient_private_space", select(privateSpace = { 1199L }, externalSpace = { error("unexpected") }).first)
        assertEquals("insufficient_external_space", select(externalSpace = { 1199L }).first)
        assertEquals("private_storage_unavailable", select(privateSpace = { throw java.io.IOException() }).first)
        assertEquals("external_storage_unavailable", select(externalSpace = { null }).first)
        assertEquals("patch_too_large", select(manifest(patchSize = 101), hash = { error("unexpected hash") }).first)
        assertEquals("target_size_unsupported", select(update.copy(apkSizeBytes = Int.MAX_VALUE.toLong() + 1)).first)
        val unknownPackage = object : ContextWrapper(context) { override fun getPackageName() = "missing.installed.package" }
        assertEquals("installed_code_unavailable", select(device = unknownPackage, hash = { error("unexpected hash") }).first)
        val skipped = update.copy(patches = listOf(update.patches.single().copy(fromVersionCode = installed - 1)))
        assertEquals("no_patch_for_base", select(skipped, hash = { error("unexpected hash") }).first)
        val info = context.applicationInfo
        val splits = info.splitSourceDirs
        try {
            info.splitSourceDirs = arrayOf("split")
            assertEquals("unsupported_split", select(hash = { error("unexpected hash") }).first)
            info.splitSourceDirs = null
            info.sourceDir = null
            assertEquals("source_dir_unavailable", select().first)
            info.sourceDir = context.cacheDir.path
            assertEquals("base_unreadable", select().first)
        } finally { info.splitSourceDirs = splits; info.sourceDir = base.path }

        val (coordinator, task) = start(update)
        repeat(2) { coordinator.beginDownload(update.latestVersionCode) {}; finish() }
        val selection = events(task).single { it.getString("event") == "selection" }
        assertEquals("delta_selected", selection.getString("reason"))
        assertEquals(installed, selection.getInt("installedCode"))
        assertEquals(100L, selection.getLong("patchBytes"))
        assertFalse(selection.toString().contains(base.path))
        assertFalse(selection.toString().contains(update.sha256))
    }

    @Config(shadows = [ApkUpdaterTest.PausedRestartRaceShadow::class])
    @Test fun pausedDeltaWaitsForNetworkAndTerminalFailureKeepsDetailAcrossSingleFallback() {
        val (coordinator, delta) = start(manifest())
        val controlled = downloads as ApkUpdaterTest.PausedRestartRaceShadow
        controlled.armNext(delta.downloadId!!, DownloadManager.STATUS_PAUSED, DownloadManager.PAUSED_WAITING_FOR_NETWORK, flipAt = 1)
        repeat(2) { coordinator.reconcile(); finish() }
        assertEquals("paused", coordinator.status.download.state)
        assertEquals(listOf("selection"), events(delta).map { it.getString("event") })
        controlled.armNext(delta.downloadId!!, DownloadManager.STATUS_FAILED, 404, flipAt = 1)
        coordinator.reconcile(); finish()
        val log = events(delta)
        assertEquals(listOf("selection", "delta_download_terminal", "fallback_attempt", "fallback_intent_committed",
            "fallback_enqueued"), log.map { it.getString("event") })
        assertEquals("patchDownloadFailed", log[1].getString("reason"))
        assertEquals("http", log[1].getString("detailReason"))
        val full = ApkUpdater(context).loadTask()!!
        request(full).status = DownloadManager.STATUS_FAILED
        coordinator.reconcile(); finish()
        coordinator.beginDownload(full.versionCode) {}; finish()
        val retry = ApkUpdater(context).loadTask()!!
        assertNotEquals(delta.token, retry.token)
        assertEquals("full", retry.packageType)
        assertEquals("fallback_full_retry", events(retry).single { it.getString("event") == "selection" }.getString("reason"))
    }

    @Test fun wrongBaseAndInsufficientSavingsChooseFullWhileThresholdBoundaryAllowsDelta() {
        val cases = listOf(
            Triple(sha("wrong".toByteArray()), 100L, "full"),
            Triple(sha(base.readBytes()), 101L, "full"),
            Triple(sha(base.readBytes()), 100L, "delta"),
        )
        for ((hash, size, expected) in cases) {
            context.getSharedPreferences("android-updates", Context.MODE_PRIVATE).edit().clear().commit()
            ShadowDownloadManager.reset()
            val (coordinator, task) = start(manifest(hash, size))
            assertEquals(expected, task.packageType)
            assertEquals(expected, coordinator.status.download.packageType)
            assertEquals(1, downloads.requestCount)
            assertEquals(if (expected == "delta") "https://example.invalid/update.delta" else "https://example.invalid/update.apk",
                request(task).uri.toString())
        }
    }

    @Test fun corruptPatchFallsBackOnceAndFailedFullDoesNotEnqueueAgain() {
        val (coordinator, delta) = start(manifest())
        assertEquals("delta", delta.packageType)
        File(context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "updates/${delta.token}.apk")
            .apply { parentFile!!.mkdirs(); writeBytes(byteArrayOf(8, 9)) }
        request(delta).status = DownloadManager.STATUS_SUCCESSFUL
        coordinator.reconcile()
        finish()
        val full = ApkUpdater(context).loadTask()!!
        assertEquals("full", full.packageType)
        assertTrue(full.fallback)
        assertEquals("https://example.invalid/update.apk", request(full).uri.toString())
        assertEquals(1, downloads.requestCount)
        request(full).status = DownloadManager.STATUS_FAILED
        repeat(3) { coordinator.reconcile(); finish() }
        assertEquals("downloadFailed", coordinator.status.download.state)
        assertEquals(full.downloadId, ApkUpdater(context).loadTask()!!.downloadId)
        assertEquals(1, downloads.requestCount)
    }

    @Test fun failedFallbackCleanupDoesNotCommitOrEnqueueFull() {
        val (coordinator, delta) = start(manifest())
        val temp = File(context.filesDir, "updates/${delta.token}.tmp")
        assertTrue(temp.mkdir())
        File(temp, "busy").writeText("cannot remove non-empty directory")
        request(delta).status = DownloadManager.STATUS_FAILED
        coordinator.reconcile(); finish()
        val stages = events(delta).map { it.getString("event") }
        assertTrue(stages.contains("fallback_cleanup_failed"))
        assertFalse(stages.contains("fallback_intent_committed"))
        assertFalse(stages.contains("fallback_enqueued"))
        assertEquals("delta", ApkUpdater(context).loadTask()!!.packageType)
    }

    @Test fun failedFullIntentSaveNeverReportsCommittedOrEnqueued() {
        var rejectCommit = false
        val wrapped = object : ContextWrapper(context) {
            override fun getApplicationContext(): Context = this
            override fun getSharedPreferences(name: String, mode: Int): SharedPreferences {
                val actual = super.getSharedPreferences(name, mode)
                return object : SharedPreferences by actual {
                    override fun edit(): SharedPreferences.Editor {
                        val actualEditor = actual.edit()
                        return object : SharedPreferences.Editor by actualEditor {
                            override fun putString(key: String?, value: String?): SharedPreferences.Editor {
                                actualEditor.putString(key, value)
                                return this
                            }
                            override fun commit() = !rejectCommit && actualEditor.commit()
                        }
                    }
                }
            }
        }
        val (coordinator, delta) = start(manifest(), ApkUpdater(wrapped))
        rejectCommit = true
        request(delta).status = DownloadManager.STATUS_FAILED
        coordinator.reconcile(); finish()
        val stages = events(delta).map { it.getString("event") }
        assertTrue(stages.contains("fallback_intent_failed"))
        assertFalse(stages.contains("fallback_intent_committed"))
        assertFalse(stages.contains("fallback_enqueued"))
    }

    @Config(shadows = [EnqueueFailureShadow::class])
    @Test fun failedFallbackEnqueueRequiresExplicitRetry() {
        val (coordinator, delta) = start(manifest())
        (downloads as EnqueueFailureShadow).refuse = true
        request(delta).status = DownloadManager.STATUS_FAILED
        repeat(3) { coordinator.reconcile(); finish() }
        val stages = events(delta).map { it.getString("event") }
        assertEquals(1, stages.count { it == "fallback_attempt" })
        assertEquals(1, stages.count { it == "fallback_intent_committed" })
        assertEquals(1, stages.count { it == "fallback_enqueue_failed" })
        assertFalse(stages.contains("fallback_enqueued"))
        assertTrue(ApkUpdater(context).loadTask()!!.fallbackEnqueueFailed)
    }

    @Test fun thrownDecoderFallsBackFromApplyAndNeverPublishesReady() {
        val updater = ApkUpdater(context) { _, _, _, _ -> throw java.io.IOException("private detail") }
        val (coordinator, delta) = start(manifest(patchSize = 2), updater)
        File(context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "updates/${delta.token}.apk")
            .writeBytes(byteArrayOf(1, 2))
        request(delta).status = DownloadManager.STATUS_SUCCESSFUL
        coordinator.reconcile(); finish()
        val log = events(delta)
        assertEquals("patchApplyFailed", log.single { it.getString("event") == "delta_apply_terminal" }.getString("reason"))
        assertFalse(log.toString().contains("private detail"))
        assertFalse(log.any { it.getString("event") == "ready" })
        assertTrue(updater.loadTask()!!.fallback)
    }

    @Test fun corruptFallbackFullStaysRejectedAcrossRestartAndExplicitRetryUsesFull() {
        val update = manifest()
        val (first, delta) = start(update)
        request(delta).status = DownloadManager.STATUS_FAILED
        first.reconcile(); finish()
        val full = ApkUpdater(context).loadTask()!!
        assertTrue(full.fallback)
        File(context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "updates/${full.token}.apk")
            .writeBytes("wrong full".toByteArray())
        request(full).status = DownloadManager.STATUS_SUCCESSFUL
        first.reconcile(); finish()
        assertEquals("verifyFailed", first.status.download.state)
        assertFalse(ApkUpdater(context).privateFile(full).exists())
        val restarted = coordinator(update)
        restarted.refresh(true); finish()
        repeat(2) { restarted.reconcile(); finish() }
        assertEquals("verifyFailed", restarted.status.download.state)
        assertEquals("hashMismatch", restarted.status.download.failureReason)
        assertEquals(0, downloads.requestCount)
        assertFalse(events(full).any { it.getString("event") == "ready" })
        restarted.beginDownload(update.latestVersionCode) {}; finish()
        val retry = ApkUpdater(context).loadTask()!!
        assertEquals("full", retry.packageType)
        assertEquals("fallback_full_retry", retry.selectionReason)
        assertFalse(retry.fallbackFullHashRejected)
        assertNotEquals(full.token, retry.token)
        assertEquals(1, downloads.requestCount)
    }

    @Test fun reconstructedTargetHashMismatchFallsBackAndNeverPublishesReady() {
        var decoded = false
        val updater = ApkUpdater(context) { _, _, output, size ->
            decoded = true
            output.writeBytes(ByteArray(size.toInt()) { 42 })
        }
        val (coordinator, delta) = start(manifest(patchSize = 2), updater)
        assertEquals("delta", delta.packageType)
        File(context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "updates/${delta.token}.apk")
            .apply { parentFile!!.mkdirs(); writeBytes(byteArrayOf(1, 2)) }
        request(delta).status = DownloadManager.STATUS_SUCCESSFUL
        coordinator.reconcile()
        finish()
        assertTrue(decoded)
        val full = updater.loadTask()!!
        assertEquals("full", full.packageType)
        assertTrue(full.fallback)
        assertFalse(updater.privateFile(full).exists())
        assertNotEquals("ready", coordinator.status.download.state)
        val notifications = context.getSystemService(Context.NOTIFICATION_SERVICE) as android.app.NotificationManager
        assertTrue(notifications.activeNotifications.isEmpty())
        assertEquals("https://example.invalid/update.apk", request(full).uri.toString())
        repeat(2) { coordinator.reconcile(); finish() }
        assertEquals(full.downloadId, updater.loadTask()!!.downloadId)
        assertEquals(1, downloads.requestCount)
    }

    @Test fun completionNotificationWaitsForExactReconstructedTargetSha() {
        val target = ByteArray(1000) { 42 }
        val update = manifest(patchSize = 2).copy(sha256 = sha(target))
        val notifications = context.getSystemService(Context.NOTIFICATION_SERVICE) as android.app.NotificationManager
        lateinit var coordinator: UpdateCoordinator
        var applied = false
        val updater = ApkUpdater(context) { _, _, output, _ ->
            state.drain()
            assertEquals("applyingDelta", coordinator.status.download.state)
            assertTrue(notifications.activeNotifications.isEmpty())
            output.writeBytes(target)
            applied = true
        }
        val started = start(update, updater)
        coordinator = started.first
        val delta = started.second
        assertTrue(notifications.activeNotifications.isEmpty())
        File(context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "updates/${delta.token}.apk")
            .apply { parentFile!!.mkdirs(); writeBytes(byteArrayOf(1, 2)) }
        request(delta).status = DownloadManager.STATUS_SUCCESSFUL
        coordinator.reconcile()
        finish()
        assertTrue(applied)
        assertEquals(update.sha256, sha(updater.privateFile(delta).readBytes()))
        assertEquals("ready", coordinator.status.download.state)
        assertEquals(1, notifications.activeNotifications.size)
        val restarted = coordinator(update, updater)
        restarted.reconcile(); finish()
        val ready = events(delta).last { it.getString("event") == "ready" }
        assertFalse("A recovered target APK length is not downloaded patch payload", ready.has("downloadedBytes"))
    }

    @Test fun tamperedReadyDeltaFallsBackBeforeInstallerHandoff() {
        val target = ByteArray(1000) { 42 }
        val update = manifest(patchSize = 2).copy(sha256 = sha(target))
        val updater = ApkUpdater(context) { _, _, output, _ -> output.writeBytes(target) }
        val (coordinator, delta) = start(update, updater)
        File(context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "updates/${delta.token}.apk")
            .apply { parentFile!!.mkdirs(); writeBytes(byteArrayOf(1, 2)) }
        request(delta).status = DownloadManager.STATUS_SUCCESSFUL
        coordinator.reconcile()
        finish()
        assertEquals("ready", coordinator.status.download.state)
        updater.privateFile(delta).writeBytes(byteArrayOf(7))
        var handedOff: File? = File("unexpected")
        coordinator.prepareInstall(delta.token) { handedOff = it }
        finish()
        assertNull(handedOff)
        val full = updater.loadTask()!!
        assertEquals("full", full.packageType)
        assertTrue(full.fallback)
        assertEquals("https://example.invalid/update.apk", request(full).uri.toString())
        assertEquals(1, downloads.requestCount)
    }
    @Test fun restartAdoptsEnqueuedFallbackAndDoesNotDuplicateItsIntent() {
        val update = manifest()
        val (first, delta) = start(update)
        request(delta).status = DownloadManager.STATUS_FAILED
        first.reconcile()
        finish()
        val full = ApkUpdater(context).loadTask()!!
        assertTrue(full.fallback)
        val preferences = context.getSharedPreferences("android-updates", Context.MODE_PRIVATE)
        val persisted = JSONObject(preferences.getString(ApkUpdater.TASK_KEY, null)!!)
        preferences.edit().putString(ApkUpdater.TASK_KEY, persisted.put("downloadId", JSONObject.NULL).toString()).commit()
        persisted.remove("selectionReason")
        preferences.edit().putString(ApkUpdater.TASK_KEY, persisted.toString()).commit()
        val restarted = coordinator(update)
        repeat(3) { restarted.reconcile(); finish() }
        val restored = ApkUpdater(context).loadTask()!!
        assertEquals(full.downloadId, restored.downloadId)
        val restore = events(full).single { it.getString("event") == "restored" }
        assertEquals("legacy_unknown", restore.getString("reason"))
        assertEquals(1, events(full).count { it.getString("event") == "selection" })
        assertEquals(full.token, restored.token)
        assertEquals("full", restarted.status.download.packageType)
        assertEquals(1, downloads.requestCount)
    }

    @Test fun restartEnqueuesSavedFallbackIntentExactlyOnceWhenNoRowExists() {
        val update = manifest()
        val (first, delta) = start(update)
        request(delta).status = DownloadManager.STATUS_FAILED
        first.reconcile()
        finish()
        val full = ApkUpdater(context).loadTask()!!
        manager.remove(full.downloadId!!)
        val preferences = context.getSharedPreferences("android-updates", Context.MODE_PRIVATE)
        val persisted = JSONObject(preferences.getString(ApkUpdater.TASK_KEY, null)!!)
        preferences.edit().putString(ApkUpdater.TASK_KEY, persisted.put("downloadId", JSONObject.NULL).toString()).commit()
        val restarted = coordinator(update)
        repeat(3) { restarted.reconcile(); finish() }
        val restored = ApkUpdater(context).loadTask()!!
        assertNotNull(restored.downloadId)
        assertNotEquals(full.downloadId, restored.downloadId)
        assertEquals(full.token, restored.token)
        assertEquals(1, downloads.requestCount)
    }
}
