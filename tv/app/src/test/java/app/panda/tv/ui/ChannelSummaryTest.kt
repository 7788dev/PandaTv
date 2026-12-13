package app.panda.tv.ui

import org.junit.Assert.assertEquals
import org.junit.Test

class ChannelSummaryTest {
    @Test fun adjacentYearsBecomeARangeButGapsStayVisible() {
        assertEquals("2022–2024", filterSummary(setOf("2024", "2022", "2023")))
        assertEquals("2021、2024", filterSummary(setOf("2021", "2024")))
        assertEquals("90年代、2024", filterSummary(setOf("90年代", "2024")))
        assertEquals("全部", filterSummary(emptySet()))
    }

    @Test fun shortensOnlyTheLongestGroupAndKeepsSpecificSelections() {
        val groups = listOf(setOf("剧情", "喜剧"), setOf("中国大陆", "中国香港"), setOf("2023", "2024"))
        val full = "剧情、喜剧  ·  中国大陆、中国香港  ·  2023–2024"
        val shorter = "剧情、喜剧  ·  中国大陆 +1  ·  2023–2024"
        assertEquals(full, channelSummary(groups, full.length) { it.length.toFloat() })
        assertEquals(shorter, channelSummary(groups, shorter.length) { it.length.toFloat() })
        assertEquals("", channelSummary(emptyList(), 320) { it.length.toFloat() })
    }
}
