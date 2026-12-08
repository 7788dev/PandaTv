package app.panda.tv.tvbox

import app.panda.tv.model.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class TvBoxPhoneManagerTest {
    @get:Rule
    val tempFolder = TemporaryFolder()

    @Test
    fun `phone console saves edits and manages independent route and live switches`() {
        val routesFile = File(tempFolder.root, "routes.json")
        val livesFile = File(tempFolder.root, "lives.json")
        val routes = TvBoxStore(routesFile)
        val lives = LiveSourceStore(livesFile)
        val children = listOf(TvBoxSubRoute("主仓", "https://example.org/main.json"),
            TvBoxSubRoute("备用仓", "https://example.org/backup.json"))
        val refreshed = mutableListOf<String>()
        val server = TvBoxLanServer(
            tvBoxStore = routes,
            liveStore = lives,
            cloudStore = CloudDriveStore(File(tempFolder.root, "cloud.json")),
            onPushRoute = { _, _, _ -> error("Phone management uses save") },
            onSaveRoute = { id, name, url, raw ->
                TvBoxImportResult(route = routes.upsertRoute(name, url, rawJson = raw, isMultiRepo = true,
                    subRoutes = children, activeSubRouteUrl = children.first().url, siteCount = 2,
                    routeId = id, activate = false))
            },
            onRouteDetail = { mapOf("sites" to listOf(mapOf("name" to "示例片源", "api" to "https://example.org/api"))) },
            onBuiltInSources = { listOf("内置一线", "内置二线") },
            onSelectChild = { id, url -> routes.selectRoute(id, url, activate = false) },
            onRefreshRoute = { refreshed.add(it) },
            onSaveLive = { id, name, url, raw -> lives.upsertSource(name, url, rawText = raw, sourceId = id,
                channelCount = 56, groupCount = 4) },
            onRefreshLive = { refreshed.add(it) },
            onDeleteRoute = { routes.deleteRoute(it) },
            onDeleteLive = { lives.deleteSource(it) },
            lanAddress = { "127.0.0.1" },
        )
        try {
            val phone = TvBoxPhoneFixture(server.startPairing().url)
            val saved = Json.parseObject(phone.post("/api/route/save", """{"name":"客厅点播","url":"https://example.org/multi.json"}"""))
            val routeId = Json.text(saved["id"])!!
            assertFalse(routes.get().routes.single().enabled)
            assertTrue(phone.get("/api/status").contains("内置二线"))
            assertTrue(phone.get("/api/route/detail?id=$routeId").contains("示例片源"))
            phone.post("/api/route/enabled", """{"id":"$routeId","enabled":true}""")
            assertTrue(routes.get().builtInEnabled)
            phone.post("/api/route/enabled", """{"id":null,"enabled":false}""")
            assertEquals(listOf(routeId), routes.get().enabledRoutes().map { it.id })
            phone.post("/api/route/save", """{"id":"$routeId","name":"客厅点播新","url":"https://example.org/edited.json"}""")
            assertEquals(routeId, routes.get().routes.single().id)
            assertTrue(routes.get().routes.single().enabled)
            phone.post("/api/route/child", """{"id":"$routeId","url":"${children.last().url}"}""")
            assertEquals(children.last().url, TvBoxStore(routesFile).get().routes.single().activeSubRouteUrl)
            val before = routes.get()
            assertEquals(400, phone.request("/api/route/child", """{"id":"$routeId","url":"https://other.example/config.json"}""").first)
            assertEquals(before, routes.get())
            phone.post("/api/route/refresh", """{"id":"$routeId"}""")
            assertEquals(listOf(routeId), refreshed)
            assertEquals(400, phone.request("/api/route/enabled", """{"id":"$routeId"}""").first)

            val live = Json.parseObject(phone.post("/api/live/save", """{"name":"客厅直播","url":"","rawJson":"#EXTM3U"}"""))
            val liveId = Json.text(live["id"])!!
            assertTrue(phone.get("/api/live/detail?id=$liveId").contains("#EXTM3U"))
            phone.post("/api/live/enabled", """{"id":"$liveId","enabled":false}""")
            phone.post("/api/live/save", """{"id":"$liveId","name":"新直播源","url":"https://example.org/live.m3u"}""")
            val reloaded = LiveSourceStore(livesFile).get().sources.single()
            assertEquals(liveId, reloaded.id)
            assertFalse(reloaded.enabled)
            assertEquals(null, reloaded.rawText)
            phone.post("/api/live/refresh", """{"id":"$liveId"}""")
            assertEquals(listOf(routeId, liveId), refreshed)
            assertEquals(401, phone.request("/api/live/delete", """{"id":"$liveId"}""", token = "old-token").first)
            assertEquals(1, lives.get().sources.size)
            phone.post("/api/live/delete", """{"id":"$liveId"}""")
            phone.post("/api/route/delete", """{"id":"$routeId"}""")
            assertTrue(lives.get().sources.isEmpty())
            assertTrue(routes.get().routes.isEmpty())
        } finally {
            server.stop()
        }
    }
}
