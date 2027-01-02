package app.panda.tv.ui

import app.panda.tv.tvbox.LiveChannel
import app.panda.tv.tvbox.LiveChannelGroup
import app.panda.tv.tvbox.ParsedLivePlaylist
import org.junit.Assert.assertEquals
import org.junit.Test

class LiveRowTest {
    private val local = LiveChannel("local", "地方台")
    private val first = LiveChannel("one", "一台")
    private val second = LiveChannel("two", "二台")
    private val group = LiveChannelGroup("新闻", listOf(first, second))
    private val playlist = ParsedLivePlaylist(listOf(local, first, second), listOf(group))

    @Test fun `returning from playback prefers the rendered channel in the current group`() {
        assertEquals(LiveRow(group.name, group.channels, 1), playlist.liveRow(group.name, first.id, second.id))
        assertEquals(LiveRow(null, playlist.channels, 2), playlist.liveRow(null, first.id, second.id))
    }

    @Test fun `returning across groups reveals the rendered channel in all channels`() {
        assertEquals(LiveRow(null, playlist.channels, 0), playlist.liveRow(group.name, first.id, local.id))
    }

    @Test fun `no rendered frame or removed channel preserves the prior selection`() {
        val expected = LiveRow(group.name, group.channels, 1)
        assertEquals(expected, playlist.liveRow(group.name, second.id, null))
        assertEquals(expected, playlist.liveRow(group.name, second.id, "removed"))
    }
}
