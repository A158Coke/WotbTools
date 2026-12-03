package com.wotbtools.app

import android.content.Context
import android.util.Log
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

/**
 * 3D 资产原生代理：App 本机 origin（`MainActivity.LOCAL_APP_ORIGIN`）不在资产服务器的
 * 浏览器 CORS allowlist 里，页面内 `fetch` 直连会被 CORS 拦截；改由 Native 在 LocalRuntimeServer 的
 * `/agent-assets/` 前缀路由里以 HttpURLConnection 匿名 GET 静态资产服务器（CORS 是浏览器机制，原生代码
 * 不受约束），字节从 Alibaba asset origin 直达设备、不经过生产网关——TX1 出口带宽不再被资产包流量占用。
 *
 * 资产基址因此保持本机路径（frontend/src/platform/runtime.js 的 ANDROID_ASSET_BASE =
 * '/agent-assets'），请求 same-origin，无需浏览器 CORS，也无需额外 CSP 白名单。
 *
 * ETag 磁盘缓存：条目 = <sha256(path)>.body + <sha256(path)>.meta（首行 ETag，次行
 * Content-Type）。命中时带 If-None-Match 条件请求，304 回放缓存；200 先全量落盘再回放
 * （先落盘换取实现简单：资产不可变，重取即得同一字节）。网络/上游失败回退陈旧缓存——
 * 资产不可变，陈旧即正确。缓存总量超限按 lastModified LRU 修剪。
 *
 * 静态资产源允许匿名读取，条件请求只依赖 ETag。换 origin 时同步
 * docs/operations/agent-asset-origin.md 与 runtime.js 的注释。
 */
object AgentAssetProxy {
    private const val TAG = "AgentAssetProxy"

    /** 与 Web 构建默认相同的生产资产 origin。 */
    private const val REMOTE_ASSET_BASE = "https://assets.wotbtools.com"

    /** 本机资产路径前缀；runtime.js 的 ANDROID_ASSET_BASE 与这里保持一致。 */
    const val LOCAL_PATH_PREFIX = "/agent-assets/"

    private const val CACHE_SUBDIR = "agent-assets"
    private const val MAX_CACHE_BYTES = 192L * 1024 * 1024
    private const val CONNECT_TIMEOUT_MS = 8_000
    private const val READ_TIMEOUT_MS = 30_000
    private const val DEFAULT_CONTENT_TYPE = "application/octet-stream"
    private val NO_STORE = mapOf("Cache-Control" to "no-store")
    private val datasetStampPath = Regex("${LOCAL_PATH_PREFIX}v/[^/]+/version\\.json")

    /** 在 LocalRuntimeServer worker 线程调用（允许网络 I/O）。 */
    internal fun intercept(context: Context, path: String, upstream: URL = URL(upstreamUrl(path))): ReplayIntentHandler.StreamResponse {
        if (path.startsWith("${LOCAL_PATH_PREFIX}compare/v1/")) return fetchLiveComparison(upstream)
        return try {
            fetchAndServe(context, path, upstream, conditional = true)
        } catch (_: IOException) {
            val cached = entry(context, path)
            if (cached != null) {
                Log.w(TAG, "upstream failed; serving stale cache for $path")
                cached.response()
            } else {
                Log.w(TAG, "upstream failed and no cache for $path")
                ReplayIntentHandler.StreamResponse(502, "Bad Gateway", headers = NO_STORE)
            }
        }
    }

    private fun fetchLiveComparison(upstream: URL): ReplayIntentHandler.StreamResponse {
        val conn = try {
            open(upstream, etag = null)
        } catch (_: IOException) {
            return ReplayIntentHandler.StreamResponse(502, "Bad Gateway", headers = NO_STORE)
        }
        try {
            val status = conn.responseCode
            val stream = if (status in 200..299) conn.inputStream else conn.errorStream
            val body = stream?.use { it.readBytes().inputStream() }
            return ReplayIntentHandler.StreamResponse(
                status, conn.responseMessage ?: "Comparison response", body, normalizeContentType(conn.contentType), NO_STORE,
            )
        } catch (_: IOException) {
            return ReplayIntentHandler.StreamResponse(502, "Bad Gateway", headers = NO_STORE)
        } finally {
            conn.disconnect()
        }
    }

    private fun fetchAndServe(context: Context, path: String, upstream: URL, conditional: Boolean): ReplayIntentHandler.StreamResponse {
        val dir = cacheDir(context)
        dir.mkdirs()
        val entry = entry(context, path)
        val conn = open(upstream, entry?.etag.takeIf { conditional && it != null })
        try {
            when (val status = conn.responseCode) {
                HttpURLConnection.HTTP_NOT_MODIFIED -> {
                    // 304：回放缓存。但等待上游响应期间，条目可能已被 trimCache 或系统
                    // cacheDir 回收删除（getCacheDir 契约允许随时清理）——此时 entry 仍
                    // 非 null 但打开文件会抛 IOException；不能把这种情况当上游失败返回
                    // 502，必须落入无条件重取。unlink 后仍在读取的流不受 POSIX 语义影
                    // 响，竞态窗口只在 open 之前，由这里的 try 覆盖。
                    val cached = entry?.takeIf { it.body.isFile }
                    if (cached != null) {
                        try {
                            return cached.response()
                        } catch (_: IOException) {
                            // 缓存文件在等待期间消失：无条件重取一次。
                        }
                    }
                    return fetchAndServe(context, path, upstream, conditional = false)
                }
                HttpURLConnection.HTTP_OK -> {
                    val stored = store(context, path, conn)
                    trimCache(dir)
                    return stored.response()
                }
                HttpURLConnection.HTTP_NOT_FOUND, HttpURLConnection.HTTP_GONE -> {
                    // A removed version stamp tells the selector to recover to the default dataset.
                    if (!datasetStampPath.matches(path)) throw IOException("asset upstream HTTP $status")
                    if (entry != null) {
                        metaFile(context, path).delete()
                        entry.body.delete()
                    }
                    val reason = if (status == HttpURLConnection.HTTP_NOT_FOUND) "Not Found" else "Gone"
                    return ReplayIntentHandler.StreamResponse(status, reason, headers = NO_STORE)
                }
                else -> throw IOException("asset upstream HTTP $status")
            }
        } finally {
            conn.disconnect()
        }
    }

    private fun open(upstream: URL, etag: String?): HttpURLConnection =
        (upstream.openConnection() as HttpURLConnection).apply {
            connectTimeout = CONNECT_TIMEOUT_MS
            readTimeout = READ_TIMEOUT_MS
            instanceFollowRedirects = true
            etag?.takeIf { it.isNotEmpty() }?.let { setRequestProperty("If-None-Match", it) }
        }

    internal fun upstreamUrl(path: String): String = REMOTE_ASSET_BASE + upstreamPath(path)

    private fun store(context: Context, path: String, conn: HttpURLConnection): Entry {
        val dir = cacheDir(context)
        val body = bodyFile(context, path)
        val tmp = File(dir, "${body.name}.${System.nanoTime()}.tmp")
        try {
            conn.inputStream.use { input ->
                tmp.outputStream().use { output -> input.copyTo(output) }
            }
            val etag = conn.getHeaderField("ETag") ?: ""
            val type = normalizeContentType(conn.contentType)
            if (!tmp.renameTo(body)) {
                body.delete()
                if (!tmp.renameTo(body)) throw IOException("asset cache rename failed")
            }
            val meta = metaFile(context, path)
            val metaTmp = File(dir, "${body.name}.${System.nanoTime()}.meta.tmp")
            metaTmp.writeText("$etag\n$type")
            meta.delete()
            metaTmp.renameTo(meta)
            return Entry(etag, type, body)
        } finally {
            tmp.delete()
        }
    }

    private fun entry(context: Context, path: String): Entry? {
        val body = bodyFile(context, path)
        val meta = metaFile(context, path)
        if (!body.isFile || !meta.isFile) return null
        val lines = try {
            meta.readLines()
        } catch (_: IOException) {
            return null
        }
        val type = normalizeContentType(lines.getOrNull(1))
        return Entry(lines.getOrNull(0) ?: "", type, body)
    }

    private fun trimCache(dir: File) {
        val bodies = dir.listFiles { f -> f.isFile && f.name.endsWith(".body") } ?: return
        val selection = trimSelection(
            bodies.map { Triple(it.name, it.length(), it.lastModified()) },
            MAX_CACHE_BYTES
        )
        for (name in selection) {
            File(dir, name).delete()
            File(dir, name.removeSuffix(".body") + ".meta").delete()
        }
    }

    private fun cacheDir(context: Context): File = File(context.cacheDir, CACHE_SUBDIR)

    private fun bodyFile(context: Context, path: String): File =
        File(cacheDir(context), cacheKey(path) + ".body")

    private fun metaFile(context: Context, path: String): File =
        File(cacheDir(context), cacheKey(path) + ".meta")

    private class Entry(val etag: String, val contentType: String, val body: File) {
        // 本地已有 ETag 磁盘缓存：no-store 避免 Gecko HTTP cache 再存一份。
        fun response() = ReplayIntentHandler.StreamResponse(200, "OK", body.inputStream(), contentType, NO_STORE)
    }

    /** 纯函数（纯 JVM 单测覆盖）：路径 → 定长缓存键。 */
    fun cacheKey(path: String): String =
        MessageDigest.getInstance("SHA-256")
            .digest(path.toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it) }

    /**
     * 纯函数（纯 JVM 单测覆盖）：本机路由路径 → 远端资产路径。资产包在**origin 根目录**
     * （/index.json、/glb/...），而页面请求带本机路由前缀 /agent-assets——拼上游
     * URL 前必须剥掉前缀并保证根路径斜杠，否则冷缓存请求会 404。
     * 缓存键（[cacheKey]）仍使用完整本机路径，两者语义不同、不得混用。
     */
    fun upstreamPath(path: String): String {
        val stripped = path.removePrefix(LOCAL_PATH_PREFIX)
        return if (stripped.startsWith("/")) stripped else "/$stripped"
    }

    /** 纯函数：上游 Content-Type（可能带 charset 参数/大小写随意）归一化为 MIME。 */
    fun normalizeContentType(raw: String?): String =
        raw?.substringBefore(';')?.trim()?.lowercase()
            ?.takeIf { it.isNotEmpty() } ?: DEFAULT_CONTENT_TYPE

    /**
     * 纯函数：entries = (body 文件名, 字节数, lastModified)；按 lastModified 升序淘汰
     * 直到总量 ≤ maxBytes，返回应删除的 body 文件名列表。
     */
    fun trimSelection(entries: List<Triple<String, Long, Long>>, maxBytes: Long): List<String> {
        var total = entries.sumOf { it.second }
        if (total <= maxBytes) return emptyList()
        val drop = mutableListOf<String>()
        for ((name, size, _) in entries.sortedBy { it.third }) {
            if (total <= maxBytes) break
            drop.add(name)
            total -= size
        }
        return drop
    }
}
