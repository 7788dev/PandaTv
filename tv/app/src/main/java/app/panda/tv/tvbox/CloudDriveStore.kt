package app.panda.tv.tvbox

import app.panda.tv.model.Json
import app.panda.tv.storage.writeAtomic
import java.io.File

/**
 * Atomic JSON store for cloud drive credentials (Quark, UC, Alipan, 115, Baidu, Tianyi, 123, PikPak, Mobile).
 * Also mirrors credentials into standard TVBox/CatVod app-private paths so loaded spider jars
 * (`wex.json`, `facat.json`, etc.) automatically inherit logged-in accounts.
 */
class CloudDriveStore(
    private val file: File,
    private val spiderSyncDirs: List<File> = emptyList(),
    private val onSpiderSync: ((Map<CloudDriveProvider, CloudDriveAccount>) -> Unit)? = null,
) {
    private val lock = Any()
    private val listeners = ArrayList<(Map<CloudDriveProvider, CloudDriveAccount>) -> Unit>()
    private val accounts = LinkedHashMap<CloudDriveProvider, CloudDriveAccount>()

    init {
        loadInitial()
        syncSpiderFilesLocked()
    }

    fun all(): Map<CloudDriveProvider, CloudDriveAccount> = synchronized(lock) { LinkedHashMap(accounts) }

    fun get(provider: CloudDriveProvider): CloudDriveAccount? = synchronized(lock) { accounts[provider] }

    fun subscribe(listener: (Map<CloudDriveProvider, CloudDriveAccount>) -> Unit): () -> Unit {
        synchronized(lock) { listeners.add(listener) }
        return { synchronized(lock) { listeners.remove(listener) } }
    }

    fun save(provider: CloudDriveProvider, credential: String, userName: String = ""): CloudDriveAccount {
        val clean = credential.trim()
        require(clean.isNotEmpty() && clean.length <= 16_384) { "网盘凭证无效" }
        val account = CloudDriveAccount(
            provider = provider,
            credential = clean,
            userName = userName.trim(),
            updatedAt = System.currentTimeMillis(),
        )
        val snapshot: Map<CloudDriveProvider, CloudDriveAccount>
        val targets: List<(Map<CloudDriveProvider, CloudDriveAccount>) -> Unit>
        synchronized(lock) {
            accounts[provider] = account
            persistLocked()
            syncSpiderFilesLocked()
            snapshot = LinkedHashMap(accounts)
            targets = listeners.toList()
        }
        for (l in targets) l(snapshot)
        return account
    }

    fun remove(provider: CloudDriveProvider) {
        val snapshot: Map<CloudDriveProvider, CloudDriveAccount>
        val targets: List<(Map<CloudDriveProvider, CloudDriveAccount>) -> Unit>
        synchronized(lock) {
            accounts.remove(provider)
            persistLocked()
            syncSpiderFilesLocked()
            snapshot = LinkedHashMap(accounts)
            targets = listeners.toList()
        }
        for (l in targets) l(snapshot)
    }

    fun syncSpiderFiles() {
        synchronized(lock) { syncSpiderFilesLocked() }
    }

    private fun loadInitial() {
        if (!file.exists()) return
        try {
            val root = Json.parseObject(file.readText(Charsets.UTF_8))
            val map = Json.row(root["accounts"])
            for ((key, raw) in map) {
                val provider = CloudDriveProvider.fromId(key) ?: continue
                val row = Json.row(raw)
                val cred = Json.text(row["credential"])?.trim().orEmpty()
                if (cred.isEmpty()) continue
                accounts[provider] = CloudDriveAccount(
                    provider = provider,
                    credential = cred,
                    userName = Json.text(row["userName"]).orEmpty(),
                    updatedAt = (row["updatedAt"] as? Number)?.toLong() ?: 0L,
                )
            }
        } catch (_: Exception) {
            accounts.clear()
        }
    }

    private fun persistLocked() {
        val encoded = linkedMapOf<String, Any?>()
        for ((provider, account) in accounts) {
            encoded[provider.id] = linkedMapOf(
                "credential" to account.credential,
                "userName" to account.userName,
                "updatedAt" to account.updatedAt,
            )
        }
        writeAtomic(file, Json.stringify(linkedMapOf("accounts" to encoded)).toByteArray(Charsets.UTF_8))
    }

    private fun syncSpiderFilesLocked() {
        if (spiderSyncDirs.isEmpty()) return
        for (dir in spiderSyncDirs) {
            try {
                dir.mkdirs()
                val tvDir = File(dir, "TV").apply { mkdirs() }
                for (provider in CloudDriveProvider.values()) {
                    val account = accounts[provider]
                    for (fileName in provider.spiderFileNames) {
                        val targets = listOf(File(dir, fileName), File(tvDir, fileName))
                        for (target in targets) {
                            if (account != null) {
                                writeAtomic(target, account.credential.toByteArray(Charsets.UTF_8))
                            } else if (target.exists()) {
                                target.delete()
                            }
                        }
                    }
                }
                val combined = linkedMapOf<String, Any?>(
                    "quark_cookie" to accounts[CloudDriveProvider.QUARK]?.credential.orEmpty(),
                    "uc_cookie" to accounts[CloudDriveProvider.UC]?.credential.orEmpty(),
                    "ali_token" to accounts[CloudDriveProvider.ALIPAN]?.credential.orEmpty(),
                    "115_cookie" to accounts[CloudDriveProvider.PAN115]?.credential.orEmpty(),
                    "baidu_cookie" to accounts[CloudDriveProvider.BAIDU]?.credential.orEmpty(),
                    "tianyi_cookie" to accounts[CloudDriveProvider.TIANYI]?.credential.orEmpty(),
                    "123_cookie" to accounts[CloudDriveProvider.PAN123]?.credential.orEmpty(),
                    "pikpak" to accounts[CloudDriveProvider.PIKPAK]?.credential.orEmpty(),
                    "yd_cookie" to accounts[CloudDriveProvider.MOBILE]?.credential.orEmpty(),
                )
                writeAtomic(File(tvDir, "cloud_drives.json"), Json.stringify(combined).toByteArray(Charsets.UTF_8))
            } catch (_: Exception) {
                // Best-effort mirror; primary store in `file` remains authoritative.
            }
        }
        runCatching { onSpiderSync?.invoke(LinkedHashMap(accounts)) }
    }
}
