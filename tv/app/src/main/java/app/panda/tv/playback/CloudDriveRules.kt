package app.panda.tv.playback

import app.panda.tv.tvbox.CloudDriveProvider
import java.net.URI
import java.util.Locale

/** Mirrors src/shared/cloud-drives.ts for TVBox routes and play lines. */
internal object CloudDriveRules {
    private val providers = listOf(
        CloudDriveProvider.QUARK to Regex("夸克|quark", RegexOption.IGNORE_CASE),
        CloudDriveProvider.UC to Regex("(?:\\buc\\b|uc网盘|uc原画|drive\\.uc\\.cn)", RegexOption.IGNORE_CASE),
        CloudDriveProvider.ALIPAN to Regex("阿里|阿里云盘|aliyun|alipan", RegexOption.IGNORE_CASE),
        CloudDriveProvider.PAN115 to Regex("115"),
        CloudDriveProvider.BAIDU to Regex("百度|baidu", RegexOption.IGNORE_CASE),
        CloudDriveProvider.TIANYI to Regex("天翼|189\\.cn|tianyi", RegexOption.IGNORE_CASE),
        CloudDriveProvider.PAN123 to Regex("123(?:云盘|网盘|pan|盘)|123pan|pan123|123684", RegexOption.IGNORE_CASE),
        CloudDriveProvider.PIKPAK to Regex("pikpak", RegexOption.IGNORE_CASE),
        CloudDriveProvider.MOBILE to Regex("移动(?:云盘|网盘)|移动原画|139\\.com|yun\\.139", RegexOption.IGNORE_CASE),
    )
    private val shareDomains = listOf(
        CloudDriveProvider.QUARK to listOf("quark.cn"),
        CloudDriveProvider.UC to listOf("uc.cn"),
        CloudDriveProvider.ALIPAN to listOf("alipan.com", "aliyundrive.com"),
        CloudDriveProvider.PAN115 to listOf("115.com"),
        CloudDriveProvider.BAIDU to listOf("pan.baidu.com", "yun.baidu.com"),
        CloudDriveProvider.TIANYI to listOf("189.cn"),
        CloudDriveProvider.PAN123 to listOf("123pan.com", "123912.com", "123684.com"),
        CloudDriveProvider.PIKPAK to listOf("mypikpak.com"),
        CloudDriveProvider.MOBILE to listOf("139.com"),
    )
    private val cloudOnlyName = Regex("网盘|云盘|盘搜|全盘|爱盘|原盘|盘库|盘迷|木偶|花卷|玩偶|七味|虎斑")
    private val cloudSpider = Regex("(?:csp_)?(?:AiNew|SoAi|AiQwMkv|SoKaKa|FakeAi115Share)", RegexOption.IGNORE_CASE)
    private val shareFallback = Regex("^(?:quark|uc|alipan|aliyun|pan115|baidu|tianyi|pan123|pikpak|mobile)(?:[\\s:*|]|$)", RegexOption.IGNORE_CASE)
    private val cloudLineName = Regex("网盘|云盘")
    private val urlLike = Regex("^[a-zA-Z][a-zA-Z0-9+.-]*://")

    fun provider(value: String): CloudDriveProvider? =
        providers.firstOrNull { (_, pattern) -> pattern.containsMatchIn(value) }?.first

    private fun siteLabel(crawlerKey: String, name: String): String =
        if (urlLike.containsMatchIn(crawlerKey)) name else "$crawlerKey $name"

    fun siteProvider(crawlerKey: String, name: String): CloudDriveProvider? = provider(siteLabel(crawlerKey, name))

    fun shareProvider(value: String): CloudDriveProvider? {
        val uri = runCatching { URI(value) }.getOrNull()
        if (uri != null && uri.scheme != null) {
            val scheme = uri.scheme.lowercase(Locale.US)
            if (scheme != "http" && scheme != "https") return null
            val host = uri.host?.lowercase(Locale.US) ?: return null
            return shareDomains.firstOrNull { (_, domains) ->
                domains.any { domain -> host == domain || host.endsWith(".$domain") }
            }?.first
        }
        return if (shareFallback.containsMatchIn(value)) provider(value) else null
    }

    fun cloudOnlySource(crawlerKey: String, name: String, api: String): Boolean {
        val label = siteLabel(crawlerKey, name)
        return cloudOnlyName.containsMatchIn(label) ||
            cloudSpider.containsMatchIn("$crawlerKey $api") ||
            provider(label) != null
    }

    fun lineAllowed(
        name: String,
        entries: List<String>,
        loggedIn: Set<CloudDriveProvider>,
        cloudOnly: Boolean,
    ): Boolean {
        val named = provider(name)
        if (named != null) return named in loggedIn
        val shares = entries.mapNotNull { shareProvider(it) }
        if (shares.isNotEmpty()) return shares.all { it in loggedIn }
        return !cloudOnly && !cloudLineName.containsMatchIn(name)
    }

    fun lineScore(
        name: String,
        entries: List<String>,
        loggedIn: Set<CloudDriveProvider>,
        cloudOnly: Boolean,
    ): Int {
        if (!lineAllowed(name, entries, loggedIn, cloudOnly)) return 0
        if (provider(name) != null) return 3
        if (entries.any { shareProvider(it) != null }) return 3
        return 2
    }
}
