package app.panda.tv.tvbox

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LiveGuideTest {
    @Test fun `CCTV times use Beijing time and adjacent programmes never play together`() {
        val schedule = LiveGuide.parseCctv("""{"data":{"cctv13":{"list":[
            {"title":"下一档","startTime":28800,"endTime":32400},
            {"title":"新闻","startTime":27000,"endTime":28800,"column_url":"https://tv.cctv.com/lm/news/"},
            {"title":"无效","startTime":28800,"endTime":28800}]}}}""").getValue("cctv13")
        assertEquals("15:30", LiveGuide.time(schedule.first().start))
        assertEquals("https://tv.cctv.com/lm/news/", schedule.first().column)
        assertEquals("下一档", schedule.single { it.playing(28800) }.title)
        val station = CctvChannels.playlist.channels[8]
        assertEquals("cctvjilu", LiveGuide.station(station))
        assertEquals("cctvchild", LiveGuide.station(station.copy(tvgId = "", name = "CCTV-14 少儿")))
        for (name in listOf("CCTV5+", "CCTV-5 PLUS", "CCTV-4K", "CCTV-18")) {
            assertNull(LiveGuide.station(station.copy(tvgId = "", name = name)))
        }
    }

    @Test fun `replay matches a full edition in the time slot and rejects clips and other broadcasts`() {
        val show = LiveProgramme("新闻直播间", 10000, 11800)
        val wrong = listOf(LiveGuide.Recording(10000, 140, "clip"), LiveGuide.Recording(13600, 1800, "next"))
        assertNull(LiveGuide.match(show, wrong))
        assertEquals("full", LiveGuide.match(show, wrong + LiveGuide.Recording(10100, 1580, "full"))?.guid)
        val short = LiveProgramme("快讯", 36000, 36900)
        assertNull(LiveGuide.match(short, listOf(
            LiveGuide.Recording(35100, 900, "previous"), LiveGuide.Recording(36900, 900, "next"),
            LiveGuide.Recording(36890, 900, "slight overlap"),
        )))
        assertEquals("correct", LiveGuide.match(short, listOf(LiveGuide.Recording(36060, 840, "correct")))?.guid)
    }

    @Test fun `daily feeds include the previous broadcast after midnight until its end`() {
        val day = LiveGuide.midnight(1_797_310_000)
        val late = LiveProgramme("夜间", day - 900, day + 900)
        val early = LiveProgramme("早间", day + 900, day + 3600)
        val schedule = mapOf(day - LiveGuide.DAY to listOf(late), day to listOf(early))
        assertEquals(listOf(late, early), LiveGuide.dailySchedule(day + 60, schedule::getValue))
        assertEquals(listOf(early), LiveGuide.dailySchedule(day + 900, schedule::getValue))
        assertEquals(listOf(early), LiveGuide.dailySchedule(day + 60) { if (it == day) listOf(early) else error("offline") })
    }

    @Test fun `append replay preserves query values on import and when reading an older cache`() {
        val playlist = LivePlaylistParser.parseM3u("""
            #EXTM3U catchup="append" catchup-source="?from={utc}"
            #EXTINF:-1,电影
            https://example.org/s/live.m3u8?channel=a%2Bb&lang=zh
        """.trimIndent())
        val channel = playlist.channels.single()
        val line = channel.lines.single()
        val old = line.copy(catchupSource = line.url + "?from={utc}")
        for (item in listOf(channel, channel.copy(lines = listOf(old)))) {
            val replay = LiveGuide.catchup(item, LiveProgramme("电影", 18000, 21600), 21600).single()
            assertEquals(line.url + "&from=18000", replay.url)
        }
    }

    @Test fun `M3U guide and replay templates survive TVBox defaults and disk cache`() {
        val playlist = LivePlaylistParser.parseM3u("""
            #EXTM3U x-tvg-url="guide.xml.gz" catchup-days="2"
            #EXTINF:-1 tvg-id="a" catchup-source="past.m3u8?from={utc}&duration={duration}",电影
            live.m3u8
        """.trimIndent(), "https://example.org/s/list.m3u")
        val source = LivePlaylistParser.applyDefaults(playlist, TvBoxLiveSpec(userAgent = "Panda"))
        val channel = LivePlaylistParser.fromCacheJson(LivePlaylistParser.toCacheJson(source))!!.channels.single()
        assertEquals("https://example.org/s/guide.xml.gz", channel.epg)
        val show = LiveProgramme("电影", 18000, 21600)
        assertTrue(LiveGuide.catchup(channel, show, 21000).isEmpty())
        val replay = LiveGuide.catchup(channel, show, 21600).single()
        assertEquals("Panda", replay.userAgent)
        assertEquals("https://example.org/s/past.m3u8?from=18000&duration=3600", replay.url)
        assertTrue(LiveGuide.catchup(channel, show, 18001 + 2 * LiveGuide.DAY).isEmpty())
    }

    @Test fun `XMLTV observes the declared zone and preserves a programme spanning midnight`() {
        val data = LiveGuide.parseXml("""<tv>
          <programme channel="a" start="20261214154500 +0000" stop="20261215001500 +0800"><title>夜间节目</title></programme>
          <programme channel="a" start="20261215001500 +0800" stop="20261215001500 +0800"><title>无效</title></programme>
        </tv>""".toByteArray())
        val programme = data.getValue("a").single()
        assertEquals("23:45", LiveGuide.time(programme.start))
        assertTrue(programme.playing(LiveGuide.midnight(programme.end)))
        assertFalse(programme.playing(programme.end))
    }
}
