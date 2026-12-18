package app.panda.tv.tvbox

import app.panda.tv.model.Json
import app.panda.tv.net.PublicNetwork

internal data class DrpyManifest(val version: Int, val config: TvBoxConfig, val configText: String) {
    companion object {
        private val siteKey = Regex("[a-z0-9-]{1,64}")
        private val groupId = Regex("official-[a-z0-9-]{1,32}")

        fun parse(raw: String): DrpyManifest {
            val root = Json.parseObject(raw)
            val version = requireNotNull(Json.positiveInt(root["version"] as? Number))
            val sites = root["sites"] as? List<*> ?: error("缺少 DRPY 站点")
            require(sites.size <= 256 && root["spider"] == null)
            val keys = HashSet<String>()
            val ids = HashSet<String>()
            val entries = sites.map { value ->
                val site = Json.row(value)
                val key = requireNotNull(site["key"] as? String)
                val id = site["groupId"] ?: "official-$key"
                val name = requireNotNull(site["name"] as? String)
                val label = site["groupName"] ?: name
                require(siteKey.matches(key) && keys.add(key) && id is String && groupId.matches(id) && ids.add(id))
                require(name.isNotBlank() && name.length <= 80 && label is String && label.isNotBlank() && label.length <= 80)
                require(("enabled" !in site || site["enabled"] is Boolean) && ("priority" !in site || site["priority"] is Number))
                val api = requireNotNull(site["api"] as? String)
                if (api != BUNDLED_DRPY_JS_API) require(PublicNetwork.validatePublicUrl(api).scheme == "https")
                site
            }.sortedByDescending { (it["priority"] as? Number)?.toDouble() ?: 0.0 }
            val parsed = if (entries.isEmpty()) TvBoxConfig("") else
                TvBoxConfigParser.parseDrpy(Json.stringify(mapOf("sites" to entries)))
            val disabled = entries.filter { it["enabled"] == false }.map { it["key"] }.toSet()
            val config = parsed.copy(pluginScope = BUILTIN_DRPY_ID, sites = parsed.sites.filterNot { it.key in disabled }
                .map { it.copy(key = "$BUILTIN_DRPY_ID:${it.key}") })
            return DrpyManifest(version, config, raw)
        }
    }
}
