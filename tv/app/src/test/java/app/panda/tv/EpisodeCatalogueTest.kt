package app.panda.tv

import app.panda.tv.playback.Candidate
import app.panda.tv.playback.CloudDriveRules
import app.panda.tv.playback.PlaySource
import app.panda.tv.playback.PlaybackMatchers
import app.panda.tv.tvbox.CloudDriveProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class EpisodeCatalogueTest {
    private fun catalogue(key: String, count: Int, file: Boolean = false, extras: String = ""): Candidate {
        val entries = (1..count).joinToString("#") { n ->
            val title = if (file) "剧集.S01E${n.toString().padStart(2, '0')}.2160p.mp4【4K】" else "第${n}集"
            "$title\$entry-$n"
        }
        return Candidate(PlaySource(key, key, "csp_Test", true, 1, emptyList(), emptyList()), key,
            PlaybackMatchers.parseTvBoxLines(key, "普通", entries + extras), false, false)
    }

    @Test fun `extras are removed and a source with several mirrors only gets one vote`() {
        val a = catalogue("a", 24)
        val b = catalogue("b", 24)
        val c = catalogue("c", 24)
        val outlier = catalogue("cloud", 26, true).let { it.copy(lines = it.lines + it.lines) }
        assertEquals(24, PlaybackMatchers.catalogueNumbers(listOf(a, b, c, outlier)).size)
        assertEquals(24, PlaybackMatchers.catalogueReference(listOf(a, b, c, outlier))?.episodes?.size)
        assertEquals(26, PlaybackMatchers.catalogueNumbers(listOf(a, b, c, catalogue("newer", 26))).size)
        val withExtras = catalogue("files", 24, true, "#先导片\$pilot#片头.mp4\$opening#片尾.mp4\$ending")
        assertEquals(24, withExtras.lines.single().episodes.size)
        assertEquals(24, PlaybackMatchers.catalogueNumbers(listOf(withExtras), 24).size)
    }

    @Test fun `a logged in Quark account does not expose Baidu lines`() {
        val lines = PlaybackMatchers.parseTvBoxLines("site", "夸克原画\$\$\$百度原画", "第1集\$quark\$\$\$第1集\$baidu", setOf(CloudDriveProvider.QUARK))
        assertEquals(listOf("夸克原画"), lines.map { it.name })
    }

    @Test fun `a lone early file directory waits for confirmation without delaying its playback`() {
        val outlier = catalogue("cloud", 26, true)
        val normal = catalogue("normal", 24)
        assertEquals(0, PlaybackMatchers.catalogueNumbers(listOf(outlier), pending = true).size)
        assertEquals(24, PlaybackMatchers.catalogueNumbers(listOf(outlier, normal), pending = true).size)
        assertEquals(24, PlaybackMatchers.catalogueNumbers(listOf(outlier, normal)).size)
        assertEquals(26, PlaybackMatchers.catalogueNumbers(listOf(outlier)).size)
    }

    @Test fun `TVBox cloud flags follow shared aliases and ignore media URL numbers`() {
        assertEquals(CloudDriveProvider.PAN115, PlaybackMatchers.classifyCloudDrive("115原画"))
        assertEquals(CloudDriveProvider.PAN123, PlaybackMatchers.classifyCloudDrive("123云盘"))
        assertEquals(CloudDriveProvider.MOBILE, PlaybackMatchers.classifyCloudDrive("移动原画"))
        assertEquals(CloudDriveProvider.ALIPAN, PlaybackMatchers.classifyCloudDrive("aliyun"))
        assertEquals(CloudDriveProvider.UC, PlaybackMatchers.classifyCloudDrive("drive.uc.cn"))
        assertEquals(CloudDriveProvider.BAIDU, CloudDriveRules.shareProvider("https://pan.baidu.com/s/share"))
        assertNull(CloudDriveRules.shareProvider("https://media.example.org/115.mp4"))
        assertNull(CloudDriveRules.shareProvider("https://cdn115.example.org/1.mp4"))
        assertFalse(CloudDriveRules.cloudOnlySource("normal", "普通秒播", "https://api.example.org/115/189/123"))
        assertFalse(CloudDriveRules.cloudOnlySource("https://api.example.org/115/189/123", "普通秒播", "https://api.example.org/115/189/123"))
        assertFalse(CloudDriveRules.cloudOnlySource("normal", "小枫4K秒播", "csp_Direct"))
        assertTrue(CloudDriveRules.cloudOnlySource("csp_AiNewMuOu", "木偶4K", "csp_AiNewMuOu"))
    }

    @Test fun `ordinary TVBox flags honor share links while direct media remains playable`() {
        val filtered = PlaybackMatchers.parseTvBoxLines(
            "site",
            "普通\$\$\$夸克原画",
            "第1集\$https://pan.baidu.com/s/share\$\$\$第1集\$quark_ep1",
            setOf(CloudDriveProvider.QUARK),
        )
        assertEquals(listOf("夸克原画"), filtered.map { it.name })
        val shared = PlaybackMatchers.parseTvBoxLines(
            "site",
            "普通",
            "第1集\$https://pan.baidu.com/s/share",
            setOf(CloudDriveProvider.BAIDU),
        )
        assertEquals(listOf("普通"), shared.map { it.name })
        val direct = PlaybackMatchers.parseTvBoxLines(
            "site",
            "普通秒播",
            "第1集\$https://media.example.org/115.mp4#第2集\$https://cdn115.example.org/1.mp4",
            emptySet(),
        )
        assertEquals(listOf("普通秒播"), direct.map { it.name })
        val cloudOnly = PlaybackMatchers.parseTvBoxLines(
            "site",
            "普通\$\$\$夸克原画",
            "第1集\$https://media.example.org/1.mp4\$\$\$第1集\$quark_ep1",
            setOf(CloudDriveProvider.QUARK),
            cloudOnly = true,
        )
        assertEquals(listOf("夸克原画"), cloudOnly.map { it.name })
    }
}
