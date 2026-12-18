package app.panda.tv.tvbox

import app.panda.tv.model.Json
import java.io.File
import java.security.MessageDigest

/** Gateway accounts belong to a repository; TV's own account center keeps its existing store. */
internal object CloudDriveScopes {
    fun store(filesDir: File, scope: String): CloudDriveStore {
        require(scope.startsWith("gateway:") && scope.length <= 4104) { "网盘仓库无效" }
        val key = MessageDigest.getInstance("SHA-256").digest(scope.toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it.toInt() and 255) }
        return CloudDriveStore(File(File(filesDir, "cloud-repositories"), "$key.json"))
    }

    fun validCredential(provider: CloudDriveProvider, credential: String): Boolean {
        val clean = credential.trim()
        if (clean.isEmpty() || clean.length > 16_384 || clean.any { it == '\r' || it == '\n' || it == '\u0000' }) return false
        val cookies = clean.split(';').mapNotNull { part ->
            val name = part.substringBefore('=').trim()
            val value = part.substringAfter('=', "").trim()
            if (name.isNotEmpty() && value.isNotEmpty()) name to value else null
        }.toMap()
        return when (provider) {
            CloudDriveProvider.QUARK, CloudDriveProvider.UC -> cookies["__pus"] != null || cookies["__puus"] != null
            CloudDriveProvider.BAIDU -> cookies["BDUSS"] != null
            CloudDriveProvider.PAN115 -> listOf("UID", "CID", "SEID").all { cookies[it] != null }
            CloudDriveProvider.ALIPAN -> clean.length >= 16 && clean.matches(Regex("[A-Za-z0-9._~+/=-]+"))
            CloudDriveProvider.PAN123 -> pan123Account(clean) != null
            else -> clean.length >= 8
        }
    }

    fun pan123Account(credential: String): Pair<String, String>? = runCatching {
        val row = Json.parseObject(credential)
        val account = Json.text(row["account"]).orEmpty().trim()
        val password = Json.text(row["password"]).orEmpty()
        if (account.isEmpty() || password.isEmpty()) null else account to password
    }.getOrNull()

    fun browserLogin(provider: CloudDriveProvider): Boolean = provider in setOf(
        CloudDriveProvider.QUARK, CloudDriveProvider.UC, CloudDriveProvider.ALIPAN,
        CloudDriveProvider.BAIDU, CloudDriveProvider.PAN115,
    )
}

/** The config-center protocol reports supported credential fields without exporting their values. */
internal object PanConfigCloud {
    private val bindings = mapOf(
        CloudDriveProvider.QUARK to Triple("quarkCookie", "setQuarkCookie", "clearQuarkCookie"),
        CloudDriveProvider.UC to Triple("ucCookie", "setUcCookie", "clearUc"),
        CloudDriveProvider.BAIDU to Triple("baiduCookie", "setBaiduCookie", "clearBaiduCookie"),
        CloudDriveProvider.PAN115 to Triple("pan115Cookie", "setPan115Cookie", "clearPan115Cookie"),
        CloudDriveProvider.TIANYI to Triple("pan189Cookie", "setPan189Cookie", "clearPan189Cookie"),
        CloudDriveProvider.PAN123 to Triple("pan123Account", "setPan123Account", "clearPan123Account"),
    )

    fun providers(fields: Set<String>): Set<CloudDriveProvider> = bindings.filterValues { it.first in fields }.keys

    fun parameters(provider: CloudDriveProvider, credential: String?): Map<String, String>? {
        val (_, setAction, clearAction) = bindings[provider] ?: return null
        val clean = credential?.trim().orEmpty()
        if (clean.isEmpty()) return mapOf("do" to "pan", "action" to clearAction)
        if (provider == CloudDriveProvider.PAN123) {
            val (account, password) = CloudDriveScopes.pan123Account(clean) ?: return null
            return mapOf("do" to "pan", "action" to setAction, "account" to account, "password" to password)
        }
        return mapOf("do" to "pan", "action" to setAction, "value" to clean)
    }
}
